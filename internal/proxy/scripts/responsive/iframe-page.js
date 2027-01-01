// Reading elements inside an iframe: their selectors and whether they show.
window.__devtool_part('responsive/iframe-page', [], function() {
  'use strict';

  /**
   * Check if element is visible in context
   */
  function isVisibleInContext(el, win) {
    if (!el || !win) return false;

    var style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }

    var rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      return false;
    }

    return true;
  }

  /**
   * Detect the screen-reader-only ("sr-only" / "visually-hidden") pattern: an
   * element clipped to ~1px with hidden overflow or a zeroing clip/clip-path.
   * These are intentionally hidden for sighted users while remaining available
   * to assistive tech, so they must not be flagged as collapsed content.
   */
  function isScreenReaderOnly(el, style, rect) {
    if (rect.width > 1 || rect.height > 1) return false;
    var overflowHidden = style.overflow === 'hidden' ||
      style.overflowX === 'hidden' || style.overflowY === 'hidden';
    var clipZero = (style.clip && style.clip !== 'auto') ||
      (style.clipPath && style.clipPath !== 'none' && style.clipPath !== 'auto');
    return overflowHidden || clipZero;
  }

  /**
   * Generate a stable selector in the given window context
   */
  function generateSelectorInContext(el, win) {
    // Try to use the utils from the iframe if available
    if (win.__devtool_utils && win.__devtool_utils.generateSelector) {
      return win.__devtool_utils.generateSelector(el);
    }

    // Fallback selector generation
    if (el.id) {
      return '#' + el.id;
    }

    var path = [];
    var current = el;

    while (current && current !== win.document) {
      var tag = current.tagName.toLowerCase();

      if (current.id) {
        path.unshift('#' + current.id);
        break;
      }

      var parent = current.parentElement;
      if (parent) {
        // nth-of-type counts SIBLINGS of the same tag (querySelectorAll would
        // count every descendant and emit a selector that resolves elsewhere).
        var siblings = [];
        for (var c = parent.firstElementChild; c; c = c.nextElementSibling) {
          if (c.tagName === current.tagName) { siblings.push(c); }
        }
        if (siblings.length > 1) {
          var index = siblings.indexOf(current) + 1;
          path.unshift(tag + ':nth-of-type(' + index + ')');
        } else {
          path.unshift(tag);
        }
      } else {
        path.unshift(tag);
      }

      current = parent;
    }

    return path.join(' > ');
  }

  return {
    isVisibleInContext: isVisibleInContext,
    isScreenReaderOnly: isScreenReaderOnly,
    generateSelectorInContext: generateSelectorInContext
  };
});
