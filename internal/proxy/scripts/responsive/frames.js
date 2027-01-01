// The offscreen iframes a page is measured in.
window.__devtool_part('responsive/frames', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;

  // Iframe pool for sequential viewport testing
  var iframePool = {
    active: null,
    container: null
  };

  /**
   * Create a hidden iframe container for viewport testing
   */
  function createContainer() {
    if (iframePool.container) {
      return iframePool.container;
    }

    var container = document.createElement('div');
    container.id = '__devtool_responsive_container';
    container.style.cssText = [
      'position: fixed',
      'top: -9999px',
      'left: -9999px',
      'visibility: hidden',
      'pointer-events: none',
      'z-index: -9999'
    ].join('; ');

    pageDom.body().appendChild(container);
    iframePool.container = container;

    return container;
  }

  /**
   * Create an iframe at specific viewport dimensions
   */
  function createIframe(viewport) {
    var iframe = document.createElement('iframe');
    iframe.style.cssText = [
      'position: absolute',
      'top: 0',
      'left: 0',
      'width: ' + viewport.width + 'px',
      'height: ' + viewport.height + 'px',
      'border: none',
      'margin: 0',
      'padding: 0',
      'overflow: auto'
    ].join('; ');

    // Same origin to inherit injected scripts — but carry the content-frame
    // marker so the proxy serves the page UNWRAPPED rather than as another
    // chrome shell (always-wrap model — docs/responsive-canonical-target.md
    // §4/§7). Without the marker this would load shell-in-shell.
    iframe.src = markedContentSrc();

    return iframe;
  }

  // markedContentSrc returns the current page URL with the content-frame marker
  // appended so an off-screen sweep iframe loads the page unwrapped.
  function markedContentSrc() {
    var rid = 'sweep-' + Date.now();
		var u = window.__devtool_context.contentURL(window.location.href, rid);
		return u ? u.toString() : window.location.href;
  }

  /**
   * Wait for iframe to load
   */
  function waitForIframeLoad(iframe, timeout) {
    timeout = timeout || 10000;

    return new Promise(function(resolve, reject) {
      var timeoutId = setTimeout(function() {
        reject(new Error('Iframe load timeout after ' + timeout + 'ms'));
      }, timeout);

      iframe.onload = function() {
        clearTimeout(timeoutId);
        resolve(iframe);
      };

      iframe.onerror = function(err) {
        clearTimeout(timeoutId);
        reject(new Error('Iframe load error: ' + err));
      };

      // Check if already loaded. Guard against the iframe's *initial*
      // about:blank document, which is readyState === 'complete' immediately
      // after the iframe is inserted — resolving on it would run every check
      // against an empty document and report zero issues.
      try {
        var doc = iframe.contentDocument;
        if (doc && doc.readyState === 'complete' &&
            iframe.contentWindow.location.href !== 'about:blank') {
          clearTimeout(timeoutId);
          resolve(iframe);
        }
      } catch (e) {
        // cross-origin — rely on onload
      }
    });
  }

  /**
   * Remove iframe from DOM
   */
  function cleanupIframe(iframe) {
    if (iframe && iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
    if (iframePool.active === iframe) {
      iframePool.active = null;
    }
  }

  return {
    iframePool: iframePool,
    createContainer: createContainer,
    createIframe: createIframe,
    waitForIframeLoad: waitForIframeLoad,
    cleanupIframe: cleanupIframe
  };
});
