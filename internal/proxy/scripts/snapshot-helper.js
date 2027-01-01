// Snapshot helpers for visual regression testing
// Integrates with existing screenshot API and MCP snapshot tool

(function() {
  'use strict';

  var core = window.__devtool_core;

  // Helper to capture current page as PageCapture format
  function captureCurrentPage() {
    return new Promise(function(resolve, reject) {
      // html2canvas is loaded on demand; ensure it, then re-enter.
      if (typeof html2canvas === 'undefined') {
        if (typeof window.__devtool_ensureHtml2canvas === 'function') {
          window.__devtool_ensureHtml2canvas().then(function() {
            captureCurrentPage().then(resolve, reject);
          }, reject);
        } else {
          reject(new Error('html2canvas not loaded'));
        }
        return;
      }

      window.__devtool_html2canvasWithIframes(document.body, {
        allowTaint: true,
        useCORS: true,
        logging: false,
        scrollY: -window.scrollY,
        scrollX: -window.scrollX,
        windowWidth: document.documentElement.scrollWidth,
        windowHeight: document.documentElement.scrollHeight
      }).then(function(canvas) {
        // Get base64 data (remove data:image/png;base64, prefix)
        var dataUrl = canvas.toDataURL('image/png');
        var base64Data = dataUrl.split(',')[1];

        resolve({
          url: window.location.pathname,
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight
          },
          screenshot_data: base64Data
        });
      }).catch(reject);
    });
  }

  // There is no daemon-side handler for a baseline/compare request sent
  // over this socket (nothing owns storing or diffing it out here), and the
  // MCP `snapshot` tool already does this correctly, end to end, against
  // real on-disk baseline storage: `snapshot {action: "screenshot", ...}`
  // captures via the daemon's proxy-exec path, then
  // `snapshot {action: "baseline"|"compare", pages: [...]}` stores/diffs
  // it. Sending a fire-and-forget message here and claiming success back
  // to the caller would be a lie — nothing on the other end ever
  // acknowledges it, still less saves or compares anything. Reject instead
  // of pretending, so a caller finds the real path.
  function noDaemonSnapshotHandler(action) {
    return Promise.reject(new Error(
      'window.__devtool_snapshot.' + action + '() has no daemon-side handler. ' +
      'Use the MCP "snapshot" tool instead: snapshot {action: "screenshot", proxy_id: "..."} ' +
      'then snapshot {action: "baseline"|"compare", pages: [...]}.'
    ));
  }

  // Create a baseline from current page
  function createBaseline(name) {
    return noDaemonSnapshotHandler('createBaseline');
  }

  // Compare current page to baseline
  function compareToBaseline(baselineName) {
    return noDaemonSnapshotHandler('compareToBaseline');
  }

  // Capture multiple pages (for multi-page baselines)
  function capturePages(urls) {
    var currentUrl = window.location.pathname;
    var pages = [];

    function captureNext(index) {
      if (index >= urls.length) {
        return Promise.resolve(pages);
      }

      var url = urls[index];

      // If URL is different from current, we can't auto-navigate
      // User needs to navigate manually or we need playwright
      if (url !== currentUrl && index === 0) {
        return captureCurrentPage().then(function(page) {
          pages.push(page);
          return pages;
        });
      }

      return captureCurrentPage().then(function(page) {
        pages.push(page);
        return captureNext(index + 1);
      });
    }

    return captureNext(0);
  }

  // Quick baseline with auto-generated name
  function quickBaseline() {
    var timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
    var name = 'quick-' + timestamp;
    return createBaseline(name);
  }

  // Export snapshot helpers
  window.__devtool_snapshot = {
    // Core functions
    captureCurrentPage: captureCurrentPage,
    createBaseline: createBaseline,
    compareToBaseline: compareToBaseline,
    capturePages: capturePages,
    quickBaseline: quickBaseline,

    // Convenience aliases
    baseline: createBaseline,
    compare: compareToBaseline,
    quick: quickBaseline,

    // Manual PageCapture creation (advanced)
    createPageCapture: function(url, screenshotData, width, height) {
      return {
        url: url || window.location.pathname,
        viewport: {
          width: width || window.innerWidth,
          height: height || window.innerHeight
        },
        screenshot_data: screenshotData
      };
    }
  };
})();
