// Responsive audit module for DevTool
// Runs layout, overflow, and accessibility audits across multiple viewport sizes

(function() {
  'use strict';

  // The host page, read only through window.__devtool_page (page-dom.js):
  // the host app's document via __devtool_context, light DOM, agnt's own
  // injection excluded. See TestAuditorsReadThePageThroughPageDom.
  var pageDom = window.__devtool_page;

  var utils = window.__devtool_utils;

  // Default viewports for responsive testing
  var DEFAULT_VIEWPORTS = [
    { name: 'mobile', width: 375, height: 667 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'desktop', width: 1440, height: 900 }
  ];

  // Iframe pool for sequential viewport testing
  var iframePool = {
    active: null,
    container: null
  };

  // Audit state for concurrent request handling
  var auditState = {
    pending: null,       // Current pending audit Promise
    lastResult: null,    // Cached result from last audit
    lastTime: 0          // Timestamp of last audit
  };

  // Debounce window in ms - return cached result if within this window
  var DEBOUNCE_WINDOW = 500;

  // Map from finding id to selector for highlight lookups.
  // Lazily references the shared registry on window.__devtool.audit so findings
  // from other audit modules (a11y, quality, css, dom) are also highlightable.
  function getSharedRegistry() {
    if (!window.__devtool) { window.__devtool = {}; }
    if (!window.__devtool.audit) { window.__devtool.audit = {}; }
    if (!window.__devtool.audit.findingSelectors) { window.__devtool.audit.findingSelectors = {}; }
    return window.__devtool.audit.findingSelectors;
  }

  // Legacy alias kept for backward-compat within this module's closures.
  var findingSelectors = {};

  /**
   * Generate a stable 8-char hex finding ID from type, selector, and message.
   * Delegates to the shared FNV-1a implementation in audit-utils.js so ids are
   * identical across every audit module.
   * @param {string} type - Issue type (layout/overflow/a11y)
   * @param {string} selector - CSS selector for the element
   * @param {string} message - Issue message
   * @returns {string} 8-char lowercase hex string
   */
  function computeFindingID(type, selector, message) {
    return window.__devtool_audit_utils.computeFindingID(type, selector, message);
  }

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

  /**
   * Run a single viewport audit
   */
  function auditViewport(viewport, options) {
    return new Promise(function(resolve, reject) {
      var container = createContainer();
      var iframe = createIframe(viewport);

      iframePool.active = iframe;
      container.appendChild(iframe);

      waitForIframeLoad(iframe, options.timeout || 10000)
        .then(function() {
          // Run audits in iframe context
          var issues = [];
          var iframeWindow = iframe.contentWindow;
          var iframeDoc = iframe.contentDocument;

          if (!iframeWindow || !iframeDoc) {
            throw new Error('Cannot access iframe content');
          }

          // Run enabled checks. A check that throws is recorded in
          // checkErrors so a broken checker cannot pass as a clean page.
          var checks = options.checks || ['layout', 'overflow', 'a11y'];
          var checkErrors = [];

          if (checks.indexOf('layout') !== -1) {
            try {
              var layoutIssues = detectLayoutIssues(iframeWindow, viewport.width);
              issues = issues.concat(layoutIssues);
            } catch (e) {
              console.warn('[DevTool] Layout check failed:', e.message);
              checkErrors.push({ check: 'layout', error: e.message });
            }
          }

          if (checks.indexOf('overflow') !== -1) {
            try {
              var overflowIssues = detectOverflowIssues(iframeWindow, viewport.width);
              issues = issues.concat(overflowIssues);
            } catch (e) {
              console.warn('[DevTool] Overflow check failed:', e.message);
              checkErrors.push({ check: 'overflow', error: e.message });
            }
          }

          // Handle a11y check (async)
          var a11yPromise;
          if (checks.indexOf('a11y') !== -1) {
            a11yPromise = runResponsiveA11yCheck(iframeWindow, viewport.width, options)
              .catch(function(e) {
                console.warn('[DevTool] A11y check failed:', e.message);
                checkErrors.push({ check: 'a11y', error: e.message });
                return [];
              });
          } else {
            a11yPromise = Promise.resolve([]);
          }

          a11yPromise.then(function(a11yIssues) {
            issues = issues.concat(a11yIssues);

            // Cleanup
            cleanupIframe(iframe);

            resolve({
              name: viewport.name,
              width: viewport.width,
              height: viewport.height,
              issues: issues,
              issueCount: issues.length,
              checkErrors: checkErrors,
              checksComplete: checkErrors.length === 0,
              timestamp: Date.now()
            });
          });
        })
        .catch(function(err) {
          cleanupIframe(iframe);
          reject(err);
        });
    });
  }

  /**
   * Detect layout issues in the given window context
   */
  function detectLayoutIssues(win, viewportWidth) {
    var doc = win.document;
    var issues = [];
    var isMobile = viewportWidth < 768;

    var elements = pageDom.forWindow(win).queryAll('*'); // light DOM, agnt excluded
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];

      // Skip hidden elements
      if (!isVisibleInContext(el, win)) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      var style = win.getComputedStyle(el);
      var selector = generateSelectorInContext(el, win);

      // Collapsed content. Skip the screen-reader-only pattern (1px + clipped):
      // it is intentionally hidden-for-sighted but present for assistive tech,
      // not a layout regression.
      if (rect.height < 1 && el.textContent && el.textContent.trim().length > 0 &&
          !isScreenReaderOnly(el, style, rect)) {
        var collapsedMsg = 'collapsed content, element has text but zero height';
        var collapsedID = computeFindingID('layout', selector, collapsedMsg);
        findingSelectors[collapsedID] = selector;
        issues.push({
          id: collapsedID,
          type: 'layout',
          severity: 'critical',
          selector: selector,
          message: collapsedMsg,
          viewportWidth: viewportWidth
        });
        continue; // Skip other checks for collapsed elements
      }

      // Fixed elements covering viewport (mobile only)
      if (isMobile && style.position === 'fixed') {
        var coverage = rect.height / win.innerHeight;
        if (coverage > 0.25) {
          var fixedMsg = 'fixed element covers ' + Math.round(coverage * 100) + '% of viewport';
          var fixedID = computeFindingID('layout', selector, fixedMsg);
          findingSelectors[fixedID] = selector;
          issues.push({
            id: fixedID,
            type: 'layout',
            severity: coverage > 0.4 ? 'warning' : 'info',
            selector: selector,
            message: fixedMsg,
            viewportWidth: viewportWidth,
            details: {
              coverage: Math.round(coverage * 100) + '%',
              height: Math.round(rect.height),
              viewportHeight: win.innerHeight
            }
          });
        }
      }

      // Margin/padding squeeze
      var containerWidth = el.parentElement
        ? el.parentElement.getBoundingClientRect().width
        : viewportWidth;
      var totalSqueeze =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) +
        parseFloat(style.marginLeft) + parseFloat(style.marginRight);

      if (totalSqueeze > rect.width * 0.3 && rect.width < 200) {
        var squeezeMsg = 'margins/padding squeeze content to ' + Math.round(rect.width) + 'px';
        var squeezeID = computeFindingID('layout', selector, squeezeMsg);
        findingSelectors[squeezeID] = selector;
        issues.push({
          id: squeezeID,
          type: 'layout',
          severity: 'warning',
          selector: selector,
          message: squeezeMsg,
          viewportWidth: viewportWidth,
          details: {
            contentWidth: Math.round(rect.width),
            containerWidth: Math.round(containerWidth),
            totalSqueeze: Math.round(totalSqueeze)
          }
        });
      }
    }

    return issues;
  }

  /**
   * Detect overflow issues in the given window context
   */
  function detectOverflowIssues(win, viewportWidth) {
    var doc = win.document;
    var issues = [];

    var elements = pageDom.forWindow(win).queryAll('*'); // light DOM, agnt excluded
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];

      // Skip hidden elements
      if (!isVisibleInContext(el, win)) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      var style = win.getComputedStyle(el);
      var selector = generateSelectorInContext(el, win);

      // Horizontal overflow
      if (rect.right > viewportWidth + 5) {
        if (style.overflowX !== 'auto' && style.overflowX !== 'scroll') {
          var hScrollMsg = 'forces horizontal scroll +' + Math.round(rect.right - viewportWidth) + 'px';
          var hScrollID = computeFindingID('overflow', selector, hScrollMsg);
          findingSelectors[hScrollID] = selector;
          issues.push({
            id: hScrollID,
            type: 'overflow',
            severity: 'critical',
            selector: selector,
            message: hScrollMsg,
            viewportWidth: viewportWidth,
            details: {
              overflow: Math.round(rect.right - viewportWidth),
              elementRight: Math.round(rect.right),
              viewportWidth: viewportWidth
            }
          });
        }
      }

      // Content clipped by overflow:hidden
      if (style.overflow === 'hidden' || style.overflowX === 'hidden') {
        if (el.scrollWidth > el.clientWidth + 10) {
          var clippedMsg = 'content clipped by overflow:hidden';
          var clippedID = computeFindingID('overflow', selector, clippedMsg);
          findingSelectors[clippedID] = selector;
          issues.push({
            id: clippedID,
            type: 'overflow',
            severity: 'warning',
            selector: selector,
            message: clippedMsg,
            viewportWidth: viewportWidth,
            details: {
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              clipped: el.scrollWidth - el.clientWidth
            }
          });
        }
      }

      // Truncated text without tooltip
      if (style.textOverflow === 'ellipsis' || style.textOverflow === 'clip') {
        if (el.scrollWidth > el.clientWidth && !el.title && !el.getAttribute('aria-label')) {
          var truncMsg = 'truncated text without title/tooltip';
          var truncID = computeFindingID('overflow', selector, truncMsg);
          findingSelectors[truncID] = selector;
          issues.push({
            id: truncID,
            type: 'overflow',
            severity: 'info',
            selector: selector,
            message: truncMsg,
            viewportWidth: viewportWidth
          });
        }
      }

      // Images hidden/squeezed by container
      if (el.tagName === 'IMG' && (rect.width < 10 || rect.height < 10)) {
        if (el.naturalWidth * el.naturalHeight > 1000) {
          var imgMsg = 'image squeezed or hidden by container';
          var imgID = computeFindingID('overflow', selector, imgMsg);
          findingSelectors[imgID] = selector;
          issues.push({
            id: imgID,
            type: 'overflow',
            severity: 'warning',
            selector: selector,
            message: imgMsg,
            viewportWidth: viewportWidth,
            details: {
              displayedWidth: Math.round(rect.width),
              displayedHeight: Math.round(rect.height),
              naturalWidth: el.naturalWidth,
              naturalHeight: el.naturalHeight
            }
          });
        }
      }
    }

    return issues;
  }

  /**
   * Filter general accessibility results for viewport relevance
   * Reuses existing auditAccessibility() results and filters for viewport-specific issues
   * @param {object} a11yResults - Results from auditAccessibility()
   * @param {number} viewportWidth - Current viewport width
   * @returns {array} Filtered issues relevant to this viewport
   */
  function filterViewportRelevant(a11yResults, viewportWidth) {
    if (!a11yResults) return [];

    var isMobile = viewportWidth < 768;
    var issues = [];
    var fixable = a11yResults.fixable || [];

    for (var i = 0; i < fixable.length; i++) {
      var issue = fixable[i];

      if (isMobile) {
        // On mobile, promote touch target and font size issues
        // Also include critical severity issues
        var isTouchTarget = issue.type && (
          issue.type.indexOf('touch') !== -1 ||
          issue.type.indexOf('target') !== -1
        );
        var isFontIssue = issue.message && (
          issue.message.indexOf('font-size') !== -1 ||
          issue.message.indexOf('zoom') !== -1
        );
        var isCritical = issue.severity === 'error' || issue.severity === 'critical';

        if (isTouchTarget || isFontIssue || isCritical) {
          var mobileMsg = issue.message;
          var mobileSel = issue.selector || '';
          var mobileID = computeFindingID('a11y', mobileSel, mobileMsg);
          findingSelectors[mobileID] = mobileSel;
          issues.push({
            id: mobileID,
            type: 'a11y',
            severity: issue.severity === 'error' ? 'critical' : issue.severity,
            selector: mobileSel,
            message: mobileMsg,
            viewportWidth: viewportWidth,
            wcag: issue.wcag || '',
            source: 'auditAccessibility'
          });
        }
      } else {
        // Desktop: filter out mobile-only issues
        var isMobileOnly = issue.type && (
          issue.type.indexOf('touch') !== -1 ||
          issue.type.indexOf('zoom') !== -1
        );

        if (!isMobileOnly) {
          var desktopMsg = issue.message;
          var desktopSel = issue.selector || '';
          var desktopID = computeFindingID('a11y', desktopSel, desktopMsg);
          findingSelectors[desktopID] = desktopSel;
          issues.push({
            id: desktopID,
            type: 'a11y',
            severity: issue.severity === 'error' ? 'critical' : issue.severity,
            selector: desktopSel,
            message: desktopMsg,
            viewportWidth: viewportWidth,
            wcag: issue.wcag || '',
            source: 'auditAccessibility'
          });
        }
      }
    }

    return issues;
  }

  /**
   * Detect viewport-specific accessibility issues (direct DOM scan)
   * Checks for issues not covered by standard accessibility audits:
   * - Touch target size (mobile)
   * - iOS zoom trigger (input font-size < 16px)
   * - Readability (font-size < 12px on mobile)
   */
  function detectViewportA11yIssues(win, viewportWidth) {
    var doc = win.document;
    var issues = [];
    var isMobile = viewportWidth < 768;

    // Only run viewport-specific checks on mobile
    if (!isMobile) {
      return issues;
    }

    var elements = pageDom.forWindow(win).queryAll('*'); // light DOM, agnt excluded
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];

      // Skip hidden elements
      if (!isVisibleInContext(el, win)) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      var style = win.getComputedStyle(el);
      var selector = generateSelectorInContext(el, win);
      var tagName = el.tagName.toLowerCase();

      // Touch target size (mobile only). tabindex="-1" is programmatic-focus
      // only (not keyboard-reachable, not a tap target), so only a non-negative
      // tabindex counts as interactive.
      var tabindexAttr = el.getAttribute('tabindex');
      var keyboardFocusable = tabindexAttr !== null && parseInt(tabindexAttr, 10) >= 0;
      var isInteractive = (
        tagName === 'a' ||
        tagName === 'button' ||
        tagName === 'input' ||
        tagName === 'select' ||
        tagName === 'textarea' ||
        el.onclick ||
        el.getAttribute('role') === 'button' ||
        keyboardFocusable
      );

      if (isInteractive && rect.width > 0 && rect.height > 0) {
        var minSize = 44; // Apple HIG minimum
        if (rect.width < minSize || rect.height < minSize) {
          var touchMsg = 'touch target smaller than 44x44px minimum';
          var touchID = computeFindingID('a11y', selector, touchMsg);
          findingSelectors[touchID] = selector;
          issues.push({
            id: touchID,
            type: 'a11y',
            severity: 'warning',
            selector: selector,
            message: touchMsg,
            viewportWidth: viewportWidth,
            details: {
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              recommended: '44x44px minimum'
            },
            source: 'viewport-scan'
          });
        }
      }

      // iOS zoom trigger (input font-size < 16px)
      if (tagName === 'input' || tagName === 'select' || tagName === 'textarea') {
        var fontSize = parseFloat(style.fontSize);
        if (fontSize < 16) {
          var zoomMsg = 'font-size ' + fontSize + 'px triggers iOS zoom (min 16px)';
          var zoomID = computeFindingID('a11y', selector, zoomMsg);
          findingSelectors[zoomID] = selector;
          issues.push({
            id: zoomID,
            type: 'a11y',
            severity: 'warning',
            selector: selector,
            message: zoomMsg,
            viewportWidth: viewportWidth,
            details: {
              fontSize: fontSize,
              recommended: '16px minimum to prevent zoom'
            },
            source: 'viewport-scan'
          });
        }
      }

      // Readability (font-size < 12px). Only elements that actually render text
      // — a small font-size on an empty spacer/icon container is not a
      // readability problem.
      var hasText = el.textContent && el.textContent.trim().length > 0;
      if (rect.width > 0 && rect.height > 0 && hasText) {
        var textFontSize = parseFloat(style.fontSize);
        if (textFontSize < 12) {
          var readMsg = 'font-size ' + textFontSize + 'px may be hard to read on mobile';
          var readID = computeFindingID('a11y', selector, readMsg);
          findingSelectors[readID] = selector;
          issues.push({
            id: readID,
            type: 'a11y',
            severity: 'info',
            selector: selector,
            message: readMsg,
            viewportWidth: viewportWidth,
            details: {
              fontSize: textFontSize,
              recommended: '14px minimum for body text'
            },
            source: 'viewport-scan'
          });
        }
      }
    }

    return issues;
  }

  /**
   * Run full accessibility check combining auditAccessibility with viewport-specific checks
   * @param {Window} win - Window context to audit
   * @param {number} viewportWidth - Current viewport width
   * @param {object} options - Audit options
   * @returns {Promise<array>} Combined accessibility issues
   */
  function runResponsiveA11yCheck(win, viewportWidth, options) {
    return new Promise(function(resolve) {
      var allIssues = [];
      var isMobile = viewportWidth < 768;

      // Run viewport-specific checks (touch targets, iOS zoom)
      var viewportIssues = detectViewportA11yIssues(win, viewportWidth);
      allIssues = allIssues.concat(viewportIssues);

      // Try to run existing accessibility audit and filter results
      if (win.__devtool_accessibility && win.__devtool_accessibility.auditAccessibility) {
        win.__devtool_accessibility.auditAccessibility({ mode: 'fast', useBasic: true })
          .then(function(a11yResults) {
            var filteredIssues = filterViewportRelevant(a11yResults, viewportWidth);
            allIssues = allIssues.concat(filteredIssues);
            resolve(allIssues);
          })
          .catch(function() {
            // If accessibility audit fails, return viewport issues only
            resolve(allIssues);
          });
      } else {
        resolve(allIssues);
      }
    });
  }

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

  /**
   * Compute the remediation `next` action for a finding: one concrete
   * __devtool helper call whose arguments come from the finding itself.
   * The Go side renders this as the finding's `next:` line; the mapping is
   * keyed off the finding's message, set by the detectors above.
   */
  function responsiveNextAction(issue) {
    var sel = issue.selector || '';
    var msg = issue.message || '';
    if (msg.indexOf('horizontal scroll') !== -1) {
      return "proxy exec __devtool.getContainer('" + sel + "')";
    }
    if (msg.indexOf('fixed element covers') !== -1) {
      return "__devtool.getStacking('" + sel + "')";
    }
    if (msg.indexOf('clipped') !== -1 || msg.indexOf('truncated') !== -1) {
      return "__devtool.getBox('" + sel + "')";
    }
    // Image overflow and everything else (layout, a11y).
    return "__devtool.inspect('" + sel + "')";
  }

  /**
   * Run the full responsive audit across all viewports
   * @param {object} options - Audit options
   * @param {array} options.viewports - Custom viewports to test
   * @param {array} options.checks - Checks to run: ['layout', 'overflow', 'a11y']
   * @param {number} options.timeout - Load timeout per viewport (ms)
   * @param {boolean} options.raw - Return raw JSON instead of compact text
   * @returns {Promise<object>} Audit results
   */
  function audit(options) {
    options = options || {};

    var viewports = options.viewports || DEFAULT_VIEWPORTS;
    var checks = options.checks || ['layout', 'overflow', 'a11y'];
    var timeout = options.timeout || 10000;

    // Debounce: if an audit is already in progress, return the existing promise
    if (auditState.pending) {
      return auditState.pending.then(function(result) {
        // After pending resolves, check if we should return cached result
        var now = Date.now();
        if (auditState.lastResult && (now - auditState.lastTime) < DEBOUNCE_WINDOW) {
          // Options might differ for raw mode, so format accordingly
          if (options.raw) {
            return formatJSON(auditState.lastResult);
          }
          return formatCompactResults(auditState.lastResult);
        }
        // If cache is stale, run a new audit
        return runAuditInternal(viewports, checks, timeout, options);
      });
    }

    // Check if we have a recent cached result
    var now = Date.now();
    if (auditState.lastResult && (now - auditState.lastTime) < DEBOUNCE_WINDOW) {
      var cachedPromise = new Promise(function(resolve) {
        if (options.raw) {
          resolve(formatJSON(auditState.lastResult));
        } else {
          resolve(formatCompactResults(auditState.lastResult));
        }
      });
      return cachedPromise;
    }

    return runAuditInternal(viewports, checks, timeout, options);
  }

  /**
   * Internal audit execution (bypasses debouncing)
   */
  function runAuditInternal(viewports, checks, timeout, options) {
    var auditPromise = new Promise(function(resolve, reject) {
      var results = {
        viewports: {},
        summary: {
          total: 0,
          critical: 0,
          warning: 0,
          info: 0
        },
        patterns: {
          mobileOnly: 0,
          tabletOnly: 0,
          desktopOnly: 0,
          crossViewport: 0
        },
        timestamp: Date.now(),
        duration: 0
      };

      var startTime = Date.now();
      var viewportIndex = 0;

      // Sequential processing to avoid memory pressure
      function processNextViewport() {
        if (viewportIndex >= viewports.length) {
          // All done - calculate patterns
          calculatePatterns(results);
          results.duration = Date.now() - startTime;

          if (options.raw) {
            // Transform to match spec format for raw JSON output
            resolve(formatJSON(results));
          } else {
            resolve(formatCompactResults(results));
          }
          return;
        }

        var viewport = viewports[viewportIndex];
        viewportIndex++;

        auditViewport(viewport, { checks: checks, timeout: timeout })
          .then(function(viewportResult) {
            // Store viewport results
            results.viewports[viewport.name] = {
              width: viewport.width,
              height: viewport.height,
              issues: viewportResult.issues,
              issueCount: viewportResult.issueCount,
              checkErrors: viewportResult.checkErrors || [],
              checksComplete: viewportResult.checksComplete !== false
            };

            // Update summary counts and attach remediation actions
            for (var i = 0; i < viewportResult.issues.length; i++) {
              var issue = viewportResult.issues[i];
              if (!issue.next) {
                issue.next = responsiveNextAction(issue);
              }
              results.summary.total++;
              if (issue.severity === 'critical') {
                results.summary.critical++;
              } else if (issue.severity === 'warning') {
                results.summary.warning++;
              } else {
                results.summary.info++;
              }
            }

            // Process next viewport
            processNextViewport();
          })
          .catch(function(err) {
            // Store error for this viewport but continue
            results.viewports[viewport.name] = {
              width: viewport.width,
              height: viewport.height,
              error: err.message,
              issues: [],
              issueCount: 0,
              checkErrors: [{ check: 'viewport', error: err.message }],
              checksComplete: false
            };

            processNextViewport();
          });
      }

      // Start processing
      processNextViewport();
    });

    // Store pending promise and handle completion
    auditState.pending = auditPromise;

    return auditPromise.then(function(result) {
      // Cache result and clear pending state
      auditState.lastResult = result;
      auditState.lastTime = Date.now();
      auditState.pending = null;
      return result;
    }).catch(function(err) {
      // Clear pending on error
      auditState.pending = null;
      throw err;
    });
  }

  /**
   * Calculate cross-viewport patterns
   */
  function calculatePatterns(results) {
    var viewportNames = Object.keys(results.viewports);
    if (viewportNames.length < 2) return;

    // Count issues per selector across viewports
    var selectorOccurrences = {};

    viewportNames.forEach(function(name) {
      var viewport = results.viewports[name];
      if (viewport.issues) {
        viewport.issues.forEach(function(issue) {
          var selector = issue.selector;
          if (!selectorOccurrences[selector]) {
            selectorOccurrences[selector] = {};
          }
          if (!selectorOccurrences[selector][issue.message]) {
            selectorOccurrences[selector][issue.message] = [];
          }
          selectorOccurrences[selector][issue.message].push(name);
        });
      }
    });

    // Classify patterns
    Object.keys(selectorOccurrences).forEach(function(selector) {
      Object.keys(selectorOccurrences[selector]).forEach(function(message) {
        var viewports = selectorOccurrences[selector][message];
        if (viewports.length === viewportNames.length) {
          results.patterns.crossViewport++;
        } else if (viewports.indexOf('mobile') !== -1 && viewports.length === 1) {
          results.patterns.mobileOnly++;
        } else if (viewports.indexOf('tablet') !== -1 && viewports.length === 1) {
          results.patterns.tabletOnly++;
        } else if (viewports.indexOf('desktop') !== -1 && viewports.length === 1) {
          results.patterns.desktopOnly++;
        }
      });
    });
  }

  /**
   * Format results in compact text format
   * Output format optimized for AI consumption
   */
  function formatCompactResults(results) {
    var lines = [];
    var viewportNames = Object.keys(results.viewports);

    lines.push('=== Responsive Audit: ' + viewportNames.length + ' viewports ===');
    lines.push('');

    viewportNames.forEach(function(name) {
      var viewport = results.viewports[name];
      var issueCount = viewport.issueCount || 0;

      lines.push(name.toUpperCase() + ' (' + viewport.width + 'px) - ' + issueCount + ' issues');

      if (viewport.error) {
        lines.push('  ERROR: ' + viewport.error);
      } else if (viewport.checkErrors && viewport.checkErrors.length > 0) {
        viewport.checkErrors.forEach(function(ce) {
          lines.push('  CHECK FAILED [' + ce.check + ']: ' + ce.error + ' (results incomplete)');
        });
      }
      if (!viewport.error && viewport.issues && viewport.issues.length > 0) {
        viewport.issues.slice(0, 10).forEach(function(issue) {
          // Icons: ! = warning/critical, o = info
          // Design spec uses ⚠ and ○, but ASCII ensures terminal compatibility
          var icon = issue.severity === 'critical' || issue.severity === 'warning' ? '!' : 'o';
          // Single line format: icon [type] selector - message #id
          var idSuffix = issue.id ? ' #' + issue.id : '';
          lines.push('  ' + icon + ' [' + issue.type + '] ' + issue.selector + ' - ' + issue.message + idSuffix);
        });

        if (viewport.issues.length > 10) {
          lines.push('  ... and ' + (viewport.issues.length - 10) + ' more issues');
        }
      }

      lines.push('');
    });

    // Summary: total issues (critical, minor) where minor = warning + info
    var minorCount = results.summary.warning + results.summary.info;
    lines.push('SUMMARY: ' + results.summary.total + ' issues (' + results.summary.critical + ' critical, ' + minorCount + ' minor)');

    // Failed checks mean the issue counts above are a lower bound, not a
    // clean bill of health — say so explicitly.
    var failedChecks = 0;
    viewportNames.forEach(function(name) {
      var v = results.viewports[name];
      if (v.checkErrors) failedChecks += v.checkErrors.length;
    });
    if (failedChecks > 0) {
      lines.push('WARNING: ' + failedChecks + ' check(s) failed — results are incomplete');
    }

    // Patterns line
    lines.push('PATTERNS: ' +
               results.patterns.mobileOnly + ' mobile-only, ' +
               results.patterns.tabletOnly + ' tablet-only, ' +
               results.patterns.crossViewport + ' cross-viewport');

    return lines.join('\n');
  }

  /**
   * Format results as JSON matching design spec
   * Transforms internal structure to spec format
   */
  function formatJSON(results) {
    var viewportNames = Object.keys(results.viewports);

    // Build viewports object with only width and issues
    var viewportsObj = {};
    var anyCheckErrors = false;
    viewportNames.forEach(function(name) {
      var viewport = results.viewports[name];
      viewportsObj[name] = {
        width: viewport.width,
        issues: viewport.issues || []
      };
      if (viewport.error) {
        viewportsObj[name].error = viewport.error;
      }
      if (viewport.checkErrors && viewport.checkErrors.length > 0) {
        viewportsObj[name].checkErrors = viewport.checkErrors;
        anyCheckErrors = true;
      }
    });

    return {
      viewports: viewportsObj,
      summary: {
        total: results.summary.total,
        critical: results.summary.critical,
        minor: results.summary.warning + results.summary.info,
        complete: !anyCheckErrors
      },
      patterns: {
        mobileOnly: results.patterns.mobileOnly,
        tabletOnly: results.patterns.tabletOnly,
        crossViewport: results.patterns.crossViewport
      }
    };
  }

  /**
   * Highlight the element matching a finding by its ID.
   * Injects a CSS outline on the element for 3 seconds, then removes it.
   * Checks both this module's local registry and the shared window.__devtool.audit.findingSelectors
   * so findings from other audit modules (a11y, quality, css, dom) are also highlightable.
   * @param {string} id - 8-char hex finding ID from an audit issue
   * @returns {boolean} true if the element was found and highlighted, false otherwise
   */
  function highlight(id) {
    var selector = findingSelectors[id] || getSharedRegistry()[id];
    if (!selector) {
      return false;
    }

    var el = pageDom.query(selector);
    if (!el) {
      return false;
    }

    var styleTag = document.getElementById('__devtool_highlight_style');
    if (!styleTag) {
      styleTag = document.createElement('style');
      styleTag.id = '__devtool_highlight_style';
      document.head.appendChild(styleTag);
    }

    var className = '__devtool_highlight_' + id;
    styleTag.textContent += '\n.' + className + ' { outline: 3px solid #f50 !important; outline-offset: 2px !important; }';
    el.classList.add(className);

    setTimeout(function() {
      el.classList.remove(className);
    }, 3000);

    return true;
  }

  // ---------------------------------------------------------------------------
  // Root-cause clustering
  //
  // detectOverflowIssues flags EVERY element whose box ends past the viewport,
  // so one 640px table yields a finding per row, cell and badge. That is a true
  // symptom list but a useless diagnosis. clusterCauses walks the flagged
  // elements and their ancestors, reads the specified CSS that pins a width
  // (min-width, a px width, fixed grid tracks, grid columns that cannot stack,
  // a flex row that does not wrap, nowrap text), and returns the few elements
  // whose constraints force the sideways scroll, each with the flagged
  // elements it explains.
  //
  // Where the browser supports constructed stylesheets, each cause is then
  // MEASURED rather than guessed: every candidate constraint is relaxed through
  // a temporary adopted stylesheet (no DOM mutation, so page MutationObservers
  // and agnt's own mutation log see nothing; removed in the same task, so
  // nothing paints), and forcesPx is how much page width that one constraint
  // still forces when all the others are relaxed. A candidate that forces 0px
  // at this width is dropped. Without that support the heuristic list stands
  // and measured is false.
  // ---------------------------------------------------------------------------

  var MAX_CAUSES = 6;

  // collectStyleRules flattens the document's same-origin style rules, keeping
  // rules inside @media blocks that match the current (framed) viewport and
  // descending into @supports / @layer / @import. Cross-origin sheets throw on
  // cssRules access and are skipped.
  function collectStyleRules(win) {
    var out = [];
    var sheets;
    try { sheets = pageDom.forWindow(win).styleSheets(); } catch (e) { return out; } // agnt's sheets excluded
    if (!sheets) return out;
    function mediaMatches(media) {
      var text = media && (media.mediaText !== undefined ? media.mediaText : String(media));
      if (!text) return true;
      try { return win.matchMedia(text).matches; } catch (e) { return true; }
    }
    function walk(rules, depth) {
      if (!rules || depth > 8) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (!r) continue;
        if (typeof r.selectorText === 'string' && r.style) { out.push(r); continue; }
        if (r.styleSheet) { // @import
          if (mediaMatches(r.media)) {
            try { walk(r.styleSheet.cssRules, depth + 1); } catch (e) { /* cross-origin */ }
          }
          continue;
        }
        if (r.media && r.cssRules) { // @media
          if (mediaMatches(r.media)) walk(r.cssRules, depth + 1);
          continue;
        }
        if (r.cssRules) walk(r.cssRules, depth + 1); // @supports, @layer
      }
    }
    for (var s = 0; s < sheets.length; s++) {
      var rules;
      try { rules = sheets[s].cssRules; } catch (e) { continue; }
      walk(rules, 0);
    }
    return out;
  }

  // specifiedValue returns the author-specified value of prop for el: the last
  // matching rule in document order (an !important declaration beats a normal
  // one), then the inline style. Specificity is not ranked — this names the
  // rule to look at, it does not re-implement the cascade.
  function specifiedValue(el, prop, rules) {
    var val = '';
    var imp = false;
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var v;
      try { v = r.style.getPropertyValue(prop); } catch (e) { continue; }
      if (!v) continue;
      var m = false;
      try { m = el.matches(r.selectorText); } catch (e) { m = false; }
      if (!m) continue;
      var pri = r.style.getPropertyPriority(prop) === 'important';
      if (pri || !imp) { val = v; imp = imp || pri; }
    }
    try {
      var inl = el.style && el.style.getPropertyValue(prop);
      if (inl && (!imp || el.style.getPropertyPriority(prop) === 'important')) val = inl;
    } catch (e) { /* no inline style */ }
    return String(val || '').trim();
  }

  // splitTopLevel splits a track list on whitespace outside (), [].
  function splitTopLevel(s) {
    var out = [];
    var depth = 0;
    var cur = '';
    s = String(s || '');
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (depth === 0 && /\s/.test(ch)) {
        if (cur) { out.push(cur); cur = ''; }
        continue;
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }

  // splitArgs splits "a, b" on top-level commas.
  function splitArgs(s) {
    var out = [];
    var depth = 0;
    var cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  function pxValue(t) {
    var m = /^(-?\d*\.?\d+)px$/i.exec(String(t || '').trim());
    return m ? parseFloat(m[1]) : null;
  }

  // classifyTrack: {fixed: px} for a px track or a minmax() with a px minimum;
  // {shrink: true} when the track may shrink to nothing (minmax(0, …), %);
  // {content: true} when its minimum is its content (fr, auto, min-content…).
  function classifyTrack(t) {
    t = String(t || '').trim().toLowerCase();
    var px = pxValue(t);
    if (px !== null) return { fixed: px };
    var mm = /^minmax\((.*)\)$/.exec(t);
    if (mm) {
      var args = splitArgs(mm[1]);
      var lo = args[0] || '';
      var lpx = pxValue(lo);
      if (lpx !== null && lpx > 0) return { fixed: lpx };
      if (lo === '0' || lpx === 0 || /%$/.test(lo)) return { shrink: true };
      return { content: true };
    }
    if (/%$/.test(t)) return { shrink: true };
    return { content: true };
  }

  // parseTracks expands a grid-template-columns value into classified tracks.
  // repeat(N, …) expands; repeat(auto-fit|auto-fill, …) reports its minimum.
  function parseTracks(spec) {
    var res = { tracks: [], autoMin: null };
    if (!spec || spec === 'none' || /subgrid|masonry/.test(spec)) return res;
    var toks = splitTopLevel(spec);
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t.charAt(0) === '[') continue; // line names
      var rep = /^repeat\((.*)\)$/i.exec(t);
      if (rep) {
        var args = splitArgs(rep[1]);
        var count = parseInt(args[0], 10);
        var inner = splitTopLevel(args.slice(1).join(',')).filter(function(x) { return x.charAt(0) !== '['; });
        if (isNaN(count)) {
          for (var a = 0; a < inner.length; a++) {
            var c = classifyTrack(inner[a]);
            if (c.fixed) res.autoMin = Math.max(res.autoMin || 0, c.fixed);
          }
          continue;
        }
        for (var n = 0; n < Math.min(count, 64); n++) {
          for (var k = 0; k < inner.length; k++) res.tracks.push(classifyTrack(inner[k]));
        }
        continue;
      }
      res.tracks.push(classifyTrack(t));
    }
    return res;
  }

  // shortName: '#id', '.class' for a div/span, 'tag.class', or 'tag'.
  function shortName(el) {
    if (!el || !el.tagName) return '?';
    var tag = el.tagName.toLowerCase();
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return '#' + el.id;
    var cls = '';
    if (typeof el.className === 'string') {
      var parts = el.className.split(/\s+/).filter(function(c) { return c && c.indexOf('__devtool') !== 0; });
      cls = parts[0] || '';
    }
    if (cls) return (tag === 'div' || tag === 'span') ? '.' + cls : tag + '.' + cls;
    return tag;
  }

  function trackItemName(el, index) {
    var kids = el.children || [];
    var child = kids[index];
    return child ? shortName(child) : '';
  }

  // constraintFor returns the width-pinning constraint el carries, or null.
  // Strong kinds name an explicit px value; weak kinds (columns, flex-row,
  // nowrap) only count when the element really is wider than it should be.
  function constraintFor(el, win, viewportWidth, rules, flagged) {
    var style;
    try { style = win.getComputedStyle(el); } catch (e) { return null; }
    if (!style || style.display === 'none' || style.display === 'contents') return null;

    // Computed min-width is the px value in browsers; the specified value
    // covers engines that do not resolve it (jsdom reports 0px).
    var minW = Math.max(pxValue(style.minWidth) || 0, pxValue(specifiedValue(el, 'min-width', rules)) || 0);
    if (minW !== null && minW > viewportWidth * 0.5) {
      return {
        kind: 'min-width', property: 'min-width', value: minW + 'px', weight: minW,
        label: 'min-width ' + Math.round(minW) + 'px',
        title: 'Can\'t shrink below ' + Math.round(minW) + 'px',
        fix: 'min-width: 0 at this width, or wrap it in an overflow-x: auto container',
        relax: 'min-width: 0 !important;'
      };
    }

    var display = style.display || '';
    if (display === 'grid' || display === 'inline-grid') {
      var spec = specifiedValue(el, 'grid-template-columns', rules);
      var parsed = parseTracks(spec);
      var fixedSum = 0;
      var fixedIdx = [];
      var shrinkable = false;
      for (var i = 0; i < parsed.tracks.length; i++) {
        var tr = parsed.tracks[i];
        if (tr.fixed) { fixedSum += tr.fixed; fixedIdx.push(i); }
        if (tr.shrink) shrinkable = true;
      }
      var n = parsed.tracks.length;
      var relaxGrid = 'grid-template-columns: minmax(0, 1fr) !important;';
      if (fixedSum > 0 && (n >= 2 || fixedSum > viewportWidth * 0.5)) {
        var vals = fixedIdx.map(function(ix) { return Math.round(parsed.tracks[ix].fixed); });
        var item = fixedIdx.length === 1 ? trackItemName(el, fixedIdx[0]) : '';
        return {
          highlightEl: fixedIdx.length === 1 ? (el.children || [])[fixedIdx[0]] || null : null,
          kind: 'grid-fixed-track', property: 'grid-template-columns', value: spec, weight: fixedSum,
          label: 'fixed ' + vals.join(' + ') + 'px column' + (vals.length > 1 ? 's' : '') + (item ? ' (' + item + ')' : ''),
          title: 'Fixed ' + vals.join(' + ') + 'px column' + (vals.length > 1 ? 's' : '') + (item ? ' (' + item + ')' : '') + ' never collapse' + (vals.length > 1 ? '' : 's'),
          fix: 'collapse to one column at this width: grid-template-columns: minmax(0, 1fr)',
          relax: relaxGrid
        };
      }
      if (parsed.autoMin && parsed.autoMin > viewportWidth * 0.5) {
        return {
          kind: 'grid-columns', property: 'grid-template-columns', value: spec, weight: parsed.autoMin,
          label: 'columns at least ' + Math.round(parsed.autoMin) + 'px wide',
          title: 'Columns stay at least ' + Math.round(parsed.autoMin) + 'px wide',
          fix: 'lower the minmax() minimum, e.g. minmax(min(100%, ' + Math.round(parsed.autoMin) + 'px), 1fr)',
          relax: relaxGrid
        };
      }
      if (n >= 2 && !shrinkable && flagged) {
        return {
          kind: 'grid-columns', property: 'grid-template-columns', value: spec, weight: n,
          label: n + ' columns that never stack',
          title: n + ' columns never stack',
          fix: 'stack them at this width: grid-template-columns: 1fr (or repeat(auto-fit, minmax(…, 1fr)))',
          relax: relaxGrid
        };
      }
    }

    var specW = specifiedValue(el, 'width', rules);
    var wpx = pxValue(specW);
    if (wpx !== null && wpx > viewportWidth * 0.5) {
      var maxW = pxValue(style.maxWidth);
      if (maxW === null || maxW > viewportWidth) {
        return {
          kind: 'fixed-width', property: 'width', value: specW, weight: wpx,
          label: 'width ' + Math.round(wpx) + 'px',
          title: 'Fixed at ' + Math.round(wpx) + 'px wide',
          fix: 'max-width: 100% (or a fluid width) instead of a fixed px width',
          relax: 'width: auto !important; max-width: 100% !important;'
        };
      }
    }

    var overflowsSelf = el.scrollWidth > el.clientWidth + 1;
    if ((display === 'flex' || display === 'inline-flex') &&
        String(style.flexDirection || 'row').indexOf('row') === 0 &&
        (style.flexWrap || 'nowrap') === 'nowrap' && overflowsSelf) {
      var count = (el.children || []).length;
      return {
        kind: 'flex-nowrap', property: 'flex-wrap', value: 'nowrap', weight: el.scrollWidth - el.clientWidth,
        label: count + ' item' + (count === 1 ? '' : 's') + ' in a row that never wraps',
        title: 'Row of ' + count + ' item' + (count === 1 ? '' : 's') + ' never wraps',
        fix: 'flex-wrap: wrap at this width',
        relax: 'flex-wrap: wrap !important;'
      };
    }

    var ws = style.whiteSpace || '';
    if (flagged && (ws === 'nowrap' || ws === 'pre') && el.textContent && el.textContent.trim()) {
      return {
        kind: 'nowrap', property: 'white-space', value: ws, weight: el.scrollWidth,
        label: 'text set to white-space: ' + ws,
        title: 'Text never wraps',
        fix: 'allow wrapping: white-space: normal (or truncate with text-overflow: ellipsis)',
        relax: 'white-space: normal !important;'
      };
    }
    return null;
  }

  // measurePage reads the framed page's real width against its viewport.
  function measurePage(win) {
    var doc = win.document;
    var de = doc.documentElement;
    var page = Math.max(de ? de.scrollWidth : 0, doc.body ? doc.body.scrollWidth : 0);
    var view = win.innerWidth || (de ? de.clientWidth : 0) || 0;
    return { pageWidth: page, viewportWidth: view, overflow: Math.max(0, page - view) };
  }

  // withRelaxSheet runs fn(relaxOnly) with a temporary adopted stylesheet on
  // the framed document. relaxOnly(list) rewrites that sheet to relax exactly
  // the given causes and returns the page width that results. No DOM
  // mutation (page MutationObservers and agnt's own mutation log see
  // nothing), and the sheet is removed in the same task, so nothing paints.
  // Returns null when constructed stylesheets are unavailable or fn threw.
  function withRelaxSheet(win, fn) {
    var doc = win.document;
    if (typeof win.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) return null;
    var sheet;
    try {
      sheet = new win.CSSStyleSheet();
      if (typeof sheet.replaceSync !== 'function') return null;
    } catch (e) { return null; }
    // adoptedStyleSheets is a live ObservableArray in Chrome: keep a COPY, or
    // the restore below would reassign the array that already holds the
    // relax sheet and leave the page permanently "fixed".
    var prev = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
    var relaxOnly = function(list) {
      var css = [];
      for (var i = 0; i < list.length; i++) css.push(list[i].selector + ' { ' + list[i].relax + ' }');
      try { sheet.replaceSync(css.join('\n')); } catch (e) { sheet.replaceSync(''); }
      return measurePage(win).pageWidth;
    };
    try {
      doc.adoptedStyleSheets = prev.concat([sheet]);
      return fn(relaxOnly);
    } catch (e) {
      return null;
    } finally {
      try { sheet.replaceSync(''); } catch (e3) { /* emptied below by removal */ }
      try { doc.adoptedStyleSheets = prev; } catch (e2) { /* restore best-effort */ }
    }
  }

  // measureContributions records each candidate's forcesPx: how much page
  // width it still forces when every other candidate is relaxed. Returns
  // false when constructed stylesheets are unavailable (the heuristic list
  // then stands).
  function measureContributions(win, causes) {
    if (!causes.length) return false;
    var out = withRelaxSheet(win, function(relaxOnly) {
      var allRelaxed = relaxOnly(causes);
      for (var i = 0; i < causes.length; i++) {
        var others = causes.filter(function(c) { return c !== causes[i]; });
        causes[i].forcesPx = Math.max(0, Math.round(relaxOnly(others) - allRelaxed));
      }
      return { allRelaxed: allRelaxed };
    });
    return out || false;
  }

  // reconcileSavings splits the overflow into slices that ADD UP to it.
  // forcesPx answers "what does this constraint force on its own", and those
  // numbers overlap (a sidebar and a table inside the column next to it both
  // push the same page edge), so they never sum to the headline. Here the
  // measured causes are relaxed one at a time, cumulatively, always taking
  // the one that saves the most next (ties: the larger forcesPx). savesPx is
  // what fixing that cause saves once the causes before it are fixed;
  // residualPx is what remains with every detected rule relaxed. So
  // sum(savesPx) + residualPx === overflow, exactly, in whole px.
  // Returns the causes in that order, or null when nothing was measurable.
  function reconcileSavings(win, causes, metrics) {
    var measured = causes.filter(function(c) { return c.relax && c.forcesPx !== undefined; });
    if (!measured.length) return null;
    var order = withRelaxSheet(win, function(relaxOnly) {
      var done = [];
      var left = measured.slice();
      var prevW = Math.round(metrics.pageWidth);
      while (left.length) {
        var best = null;
        var bestW = 0;
        for (var i = 0; i < left.length; i++) {
          var w = Math.round(relaxOnly(done.concat([left[i]])));
          if (!best || w < bestW || (w === bestW && (left[i].forcesPx || 0) > (best.forcesPx || 0))) {
            best = left[i];
            bestW = w;
          }
        }
        best.savesPx = Math.max(0, prevW - Math.max(bestW, metrics.viewportWidth));
        prevW = Math.max(bestW, metrics.viewportWidth);
        done.push(best);
        left.splice(left.indexOf(best), 1);
      }
      return done;
    });
    if (!order) return null;
    var sum = 0;
    order.forEach(function(c) { sum += c.savesPx; });
    return { order: order, residualPx: Math.max(0, metrics.overflow - sum) };
  }

  /**
   * Collapse per-element overflow findings into the few constraints causing
   * them. Returns {pageWidth, viewportWidth, overflow, causes[], unattributed,
   * flagged, measured, reconciled, residualPx?, headline}. Each cause: {n,
   * selector, name, kind, property, value, label, title, fix, affected,
   * forcesPx?, savesPx?, relax?, overflowPx}. When reconciled, the causes
   * are in fix order and sum(savesPx) + residualPx === overflow.
   * @param {Window} win - framed page window
   * @param {array} findings - detector findings at this width
   */
  function clusterCauses(win, findings) {
    var doc = win.document;
    var metrics = measurePage(win);
    var vw = metrics.viewportWidth;
    var result = {
      pageWidth: metrics.pageWidth,
      viewportWidth: vw,
      overflow: metrics.overflow,
      causes: [],
      unattributed: 0,
      flagged: 0,
      measured: false,
      headline: ''
    };

    // Flagged = elements forcing horizontal scroll.
    var flaggedEls = [];
    var flaggedSet = new Map();
    (findings || []).forEach(function(f) {
      if (!f || f.type !== 'overflow' || !f.details || f.details.overflow === undefined || !f.selector) return;
      var el = null;
      el = pageDom.forWindow(win).query(f.selector);
      if (!el || flaggedSet.has(el)) return;
      flaggedSet.set(el, f);
      flaggedEls.push(el);
    });
    result.flagged = flaggedEls.length;

    var rules = collectStyleRules(win);
    var root = doc.documentElement;
    var body = doc.body;

    // Candidates: flagged elements and their ancestors (below body), in
    // document order.
    var candSet = new Map();
    var cands = [];
    flaggedEls.forEach(function(el) {
      var cur = el;
      var guard = 0;
      while (cur && cur !== body && cur !== root && cur.nodeType === 1 && guard++ < 64) {
        if (!candSet.has(cur)) { candSet.set(cur, true); cands.push(cur); }
        cur = cur.parentElement;
      }
    });
    cands.sort(function(a, b) {
      if (a === b) return 0;
      var pos = a.compareDocumentPosition(b);
      return (pos & 4) ? -1 : 1; // DOCUMENT_POSITION_FOLLOWING
    });

    var causes = [];
    var causeOf = new Map();
    cands.forEach(function(el) {
      var c = constraintFor(el, win, vw, rules, flaggedSet.has(el));
      if (!c) return;
      c.el = el;
      c.name = shortName(el);
      c.selector = flaggedSet.has(el) ? flaggedSet.get(el).selector : generateSelectorInContext(el, win);
      c.affected = 0;
      var r = el.getBoundingClientRect();
      c.overflowPx = Math.max(0, Math.round(Math.max(r.right, r.left + el.scrollWidth) - vw));
      causes.push(c);
      causeOf.set(el, c);
    });

    if (causes.length) {
      var m = measureContributions(win, causes);
      if (m) {
        result.measured = true;
        result.residualPx = Math.max(0, Math.round(m.allRelaxed - vw));
        causes = causes.filter(function(c) { return c.forcesPx > 0; });
        causeOf = new Map();
        causes.forEach(function(c) { causeOf.set(c.el, c); });
      }
    }

    // Attribute every flagged element to its nearest cause (self or ancestor).
    var orphans = [];
    flaggedEls.forEach(function(el) {
      var cur = el;
      var guard = 0;
      while (cur && cur !== body && guard++ < 64) {
        var c = causeOf.get(cur);
        if (c) { c.affected++; return; }
        cur = cur.parentElement;
      }
      orphans.push(el);
    });

    // Overflow no constraint explains: name the outermost flagged elements so
    // the residue is visible rather than silently dropped.
    if (orphans.length && (!result.measured || result.residualPx > 0 || !causes.length)) {
      var outer = orphans.filter(function(el) {
        var p = el.parentElement;
        while (p && p !== body) {
          if (flaggedSet.has(p) && orphans.indexOf(p) !== -1) return false;
          p = p.parentElement;
        }
        return true;
      });
      outer.slice(0, 2).forEach(function(el) {
        var f = flaggedSet.get(el);
        var px = f.details.overflow || 0;
        var under = 0;
        orphans.forEach(function(o) { if (o === el || el.contains(o)) under++; });
        causes.push({
          el: el, name: shortName(el), selector: f.selector, kind: 'overflow',
          property: '', value: '', weight: px, overflowPx: px, affected: under,
          label: 'ends ' + px + 'px past the edge',
          title: 'Unexplained · ends ' + px + 'px past the edge',
          fix: 'inspect its width: __devtool.getContainer(\'' + f.selector + '\')'
        });
        orphans = orphans.filter(function(o) { return !(o === el || el.contains(o)); });
      });
    }
    result.unattributed = orphans.length;

    causes.sort(function(a, b) {
      var fa = a.forcesPx !== undefined ? a.forcesPx : -1;
      var fb = b.forcesPx !== undefined ? b.forcesPx : -1;
      if (fa !== fb) return fb - fa;
      return (b.weight || 0) - (a.weight || 0);
    });
    causes = causes.slice(0, MAX_CAUSES);
    result.reconciled = false;
    if (result.measured && metrics.overflow > 0) {
      var rec = reconcileSavings(win, causes, metrics);
      if (rec) {
        var rest = causes.filter(function(c) { return rec.order.indexOf(c) === -1; });
        causes = rec.order.concat(rest);
        result.residualPx = rec.residualPx;
        result.reconciled = true;
      }
    }
    result.causes = causes.map(function(c, i) {
      var out = {
        n: i + 1,
        selector: c.selector,
        name: c.name,
        kind: c.kind,
        property: c.property,
        value: c.value,
        label: c.label,
        title: c.title || c.label,
        fix: c.fix,
        affected: c.affected,
        overflowPx: c.overflowPx
      };
      if (c.highlightEl) {
        try { out.highlightSelector = generateSelectorInContext(c.highlightEl, win); } catch (e) { /* outline the grid */ }
      }
      if (c.forcesPx !== undefined) out.forcesPx = c.forcesPx;
      if (c.savesPx !== undefined) out.savesPx = c.savesPx;
      if (c.relax) out.relax = c.relax;
      return out;
    });
    result.headline = headlineFor(result);
    return result;
  }

  function headlineFor(r) {
    if (r.overflow <= 0) {
      return 'fits at ' + r.viewportWidth + 'px · no sideways scroll';
    }
    var n = r.causes.length;
    return 'page ' + r.pageWidth + 'px in a ' + r.viewportWidth + 'px viewport · +' +
      r.overflow + 'px sideways scroll · ' + n + ' cause' + (n === 1 ? '' : 's');
  }

  /**
   * The page's own width breakpoints, parsed from @media rules (min-/max-width
   * and range syntax, px or em/rem at 16px). Sorted, unique, in px.
   */
  function parseBreakpoints(win) {
    var seen = {};
    var out = [];
    function add(v) {
      v = Math.round(v);
      if (v >= 200 && v <= 4000 && !seen[v]) { seen[v] = true; out.push(v); }
    }
    function scanText(t) {
      var re = /(?:(?:min|max)-width\s*:\s*|width\s*[<>]=?\s*)(\d*\.?\d+)(px|em|rem)/gi;
      var m;
      while ((m = re.exec(t)) !== null) {
        var v = parseFloat(m[1]);
        add(m[2].toLowerCase() === 'px' ? v : v * 16);
      }
    }
    function walk(rules, depth) {
      if (!rules || depth > 8) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (!r) continue;
        if (r.media && r.media.mediaText) scanText(r.media.mediaText);
        if (r.styleSheet) { try { walk(r.styleSheet.cssRules, depth + 1); } catch (e) { /* x-origin */ } }
        if (r.cssRules) walk(r.cssRules, depth + 1);
      }
    }
    var sheets;
    try { sheets = pageDom.forWindow(win).styleSheets(); } catch (e) { return out; } // agnt's sheets excluded
    for (var s = 0; sheets && s < sheets.length; s++) {
      try { walk(sheets[s].cssRules, 0); } catch (e) { /* cross-origin */ }
    }
    out.sort(function(a, b) { return a - b; });
    return out;
  }

  // Export module
  window.__devtool_responsive = {
    audit: audit,
    detectLayoutIssues: detectLayoutIssues,
    detectOverflowIssues: detectOverflowIssues,
    detectViewportA11yIssues: detectViewportA11yIssues,
    filterViewportRelevant: filterViewportRelevant,
    runResponsiveA11yCheck: runResponsiveA11yCheck,
    clusterCauses: clusterCauses,
    measurePage: measurePage,
    relaxedPageWidth: function(win, causes) {
      return withRelaxSheet(win, function(relaxOnly) { return relaxOnly(causes || []); });
    },
    parseBreakpoints: parseBreakpoints,
    parseTracks: parseTracks,
    DEFAULT_VIEWPORTS: DEFAULT_VIEWPORTS
  };

  // Register highlight under window.__devtool.audit namespace
  if (!window.__devtool) {
    window.__devtool = {};
  }
  if (!window.__devtool.audit) {
    window.__devtool.audit = {};
  }
  window.__devtool.audit.highlight = highlight;
})();
