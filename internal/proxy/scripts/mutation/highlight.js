// Showing a change on the page.
window.__devtool_part('mutation/highlight', [
  'mutation/settings', 'mutation/dom-changes'
], function(
  settings, domChanges
) {
  'use strict';

  var hasMap = typeof Map !== 'undefined';

  var highlightElements = hasMap ? new Map() : null;
  var highlightFallback = []; // Fallback if Map not available

  // Safe highlight with full error handling
  function highlightMutation(element, color) {
    // Check if highlighting is enabled
    if (!settings.config.enableHighlighting) return;

    if (!element || !(element instanceof HTMLElement)) return;
    if (domChanges.shouldIgnore(element)) return;
    if (typeof color !== 'string') return;

    try {
      if (!element.style) return;

      var originalBg = element.style.backgroundColor || '';
      var originalOutline = element.style.outline || '';
      var originalTransition = element.style.transition || '';

      // Apply highlight styles
      try {
        element.style.transition = 'background-color 0.3s, outline 0.3s';
        element.style.backgroundColor = color;

        try {
          var outlineColor = color.replace('0.2', '0.8');
          element.style.outline = '2px solid ' + outlineColor;
        } catch (e) {
          // Color replace failed - use original
          element.style.outline = '2px solid ' + color;
        }
      } catch (e) {
        settings.reportError('highlight_style_apply_failed', e);
        return;
      }

      // Store for cleanup
      var id = 'mutation-' + Date.now() + '-' + Math.random();
      var highlightInfo = {
        element: element,
        originalBg: originalBg,
        originalOutline: originalOutline,
        originalTransition: originalTransition
      };

      if (highlightElements) {
        highlightElements.set(id, highlightInfo);
      } else {
        highlightFallback.push({ id: id, info: highlightInfo });
      }

      // Schedule cleanup
      setTimeout(function() {
        try {
          var info = null;

          if (highlightElements) {
            info = highlightElements.get(id);
            highlightElements.delete(id);
          } else {
            for (var i = 0; i < highlightFallback.length; i++) {
              if (highlightFallback[i].id === id) {
                info = highlightFallback[i].info;
                highlightFallback.splice(i, 1);
                break;
              }
            }
          }

          if (info && info.element && info.element.style) {
            try {
              info.element.style.backgroundColor = info.originalBg;
              info.element.style.outline = info.originalOutline;

              setTimeout(function() {
                try {
                  if (info.element && info.element.style) {
                    info.element.style.transition = info.originalTransition;
                  }
                } catch (e) {
                  // Element may be removed - ignore
                }
              }, 300);
            } catch (e) {
              // Style restoration failed - ignore
            }
          }
        } catch (e) {
          settings.reportError('highlight_cleanup_failed', e);
        }
      }, settings.config.highlightDuration);

    } catch (e) {
      settings.reportError('highlightMutation_failed', e);
    }
  }

  return {
    highlightMutation: highlightMutation
  };
});
