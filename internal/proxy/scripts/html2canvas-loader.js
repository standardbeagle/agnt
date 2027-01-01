(function() {
  'use strict';

  // On-demand loader for html2canvas-pro. The library is ~211KB and is only
  // needed when a screenshot is actually captured (MCP snapshot tool, design
  // capture, indicator capture mode, sketch background). Shipping it in the
  // always-injected head bundle blocked first paint of every proxied page and
  // parsed 211KB in every frame that never captures. Instead it is served
  // lazily from /__devtool_html2canvas and injected only on first use — the
  // same pattern accessibility.js already uses for axe-core.
  //
  // Exposes window.__devtool_ensureHtml2canvas(): Promise<void> that resolves
  // once window.html2canvas is a callable function. Idempotent and safe to call
  // concurrently — a single in-flight load is shared by all callers.

  if (typeof window.__devtool_ensureHtml2canvas === 'function') {
    return; // already installed in this frame
  }

  var inflight = null; // shared Promise while the script tag is loading

  window.__devtool_ensureHtml2canvas = function() {
    if (typeof window.html2canvas === 'function') {
      return Promise.resolve();
    }
    if (inflight) {
      return inflight;
    }
    inflight = new Promise(function(resolve, reject) {
      // A concurrent frame/script may have injected it between the check above
      // and here; re-check before appending a duplicate tag.
      if (typeof window.html2canvas === 'function') {
        resolve();
        return;
      }
      var existing = document.querySelector('script[data-devtool-html2canvas]');
      if (existing) {
        existing.addEventListener('load', function() { resolve(); });
        existing.addEventListener('error', function() { reject(new Error('html2canvas failed to load')); });
        return;
      }
      var script = document.createElement('script');
      script.src = '/__devtool_html2canvas';
      script.setAttribute('data-devtool-html2canvas', '1');
      script.onload = function() {
        if (typeof window.html2canvas === 'function') {
          resolve();
        } else {
          reject(new Error('html2canvas loaded but window.html2canvas is undefined'));
        }
      };
      script.onerror = function() {
        inflight = null; // allow a retry on the next capture attempt
        reject(new Error('html2canvas failed to load from /__devtool_html2canvas'));
      };
      (document.head || document.documentElement).appendChild(script);
    });
    return inflight;
  };

  // Captures an element with its same-origin iframes. html2canvas paints an
  // iframe as an empty white box, so each one's content is rendered first and
  // put in its place in the clone. Needs html2canvas to be loaded.
  window.__devtool_html2canvasWithIframes = function(element, canvasOpts) {
    var root = element === document.body ? document.documentElement : element;
    var iframes = Array.prototype.slice.call(root.querySelectorAll('iframe'));
    if (element.tagName === 'IFRAME') iframes.unshift(element);
    if (iframes.length === 0) return html2canvas(element, canvasOpts);

    // Wait for a paint cycle in the given document's window
    function waitForPaint(win) {
      return new Promise(function(resolve) {
        var raf = (win && win.requestAnimationFrame) || requestAnimationFrame;
        raf(function() { raf(function() { resolve(); }); });
      });
    }

    var renderPromises = iframes.map(function(iframe) {
      try {
        var doc = iframe.contentDocument || iframe.contentWindow.document;
        if (!doc || !doc.body || doc.body.scrollHeight <= 0) {
          return Promise.resolve(null);
        }
        // Wait for iframe content to paint, then capture at untransformed dimensions
        var iframeWin = iframe.contentWindow;
        return waitForPaint(iframeWin).then(function() {
          return html2canvas(doc.body, {
            allowTaint: true,
            useCORS: true,
            logging: false,
            width: iframe.clientWidth || iframe.offsetWidth,
            height: iframe.clientHeight || iframe.offsetHeight
          });
        }).then(function(c) {
          return c.toDataURL('image/png');
        }).catch(function() { return null; });
      } catch (e) {
        return Promise.resolve(null); // cross-origin — skip
      }
    });

    return Promise.all(renderPromises).then(function(dataUrls) {
      var origOnclone = canvasOpts.onclone;
      canvasOpts.onclone = function(clonedDoc, clonedEl) {
        var clonedRoot = clonedEl || clonedDoc.documentElement;
        var clonedIframes = Array.prototype.slice.call(
          clonedRoot.querySelectorAll('iframe')
        );
        clonedIframes.forEach(function(cf, i) {
          if (!dataUrls[i] || !cf.parentNode) return;
          var img = clonedDoc.createElement('img');
          img.src = dataUrls[i];
          var computed = window.getComputedStyle(iframes[i]);
          img.style.width = computed.width;
          img.style.height = computed.height;
          img.style.display = computed.display === 'none' ? 'none' : 'block';
          img.style.border = computed.border;
          img.style.margin = computed.margin;
          // Preserve CSS transforms (e.g. scale() on preview iframes)
          if (computed.transform && computed.transform !== 'none') {
            img.style.transform = computed.transform;
            img.style.transformOrigin = computed.transformOrigin;
          }
          cf.parentNode.replaceChild(img, cf);
        });
        if (origOnclone) origOnclone(clonedDoc, clonedEl);
      };
      return html2canvas(element, canvasOpts);
    });
  };
})();
