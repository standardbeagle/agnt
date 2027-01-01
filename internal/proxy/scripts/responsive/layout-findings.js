// What breaks at a width: layout, overflow and accessibility.
window.__devtool_part('responsive/layout-findings', [
  'responsive/iframe-page', 'responsive/highlight'
], function(
  iframePage, highlight
) {
  'use strict';

  var pageDom = window.__devtool_page;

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
      if (!iframePage.isVisibleInContext(el, win)) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      var style = win.getComputedStyle(el);
      var selector = iframePage.generateSelectorInContext(el, win);

      // Collapsed content. Skip the screen-reader-only pattern (1px + clipped):
      // it is intentionally hidden-for-sighted but present for assistive tech,
      // not a layout regression.
      if (rect.height < 1 && el.textContent && el.textContent.trim().length > 0 &&
          !iframePage.isScreenReaderOnly(el, style, rect)) {
        var collapsedMsg = 'collapsed content, element has text but zero height';
        var collapsedID = highlight.computeFindingID('layout', selector, collapsedMsg);
        highlight.findingSelectors[collapsedID] = selector;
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
          var fixedID = highlight.computeFindingID('layout', selector, fixedMsg);
          highlight.findingSelectors[fixedID] = selector;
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
        var squeezeID = highlight.computeFindingID('layout', selector, squeezeMsg);
        highlight.findingSelectors[squeezeID] = selector;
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
      if (!iframePage.isVisibleInContext(el, win)) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      var style = win.getComputedStyle(el);
      var selector = iframePage.generateSelectorInContext(el, win);

      // Horizontal overflow
      if (rect.right > viewportWidth + 5) {
        if (style.overflowX !== 'auto' && style.overflowX !== 'scroll') {
          var hScrollMsg = 'forces horizontal scroll +' + Math.round(rect.right - viewportWidth) + 'px';
          var hScrollID = highlight.computeFindingID('overflow', selector, hScrollMsg);
          highlight.findingSelectors[hScrollID] = selector;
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
          var clippedID = highlight.computeFindingID('overflow', selector, clippedMsg);
          highlight.findingSelectors[clippedID] = selector;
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
          var truncID = highlight.computeFindingID('overflow', selector, truncMsg);
          highlight.findingSelectors[truncID] = selector;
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
          var imgID = highlight.computeFindingID('overflow', selector, imgMsg);
          highlight.findingSelectors[imgID] = selector;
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
          var mobileID = highlight.computeFindingID('a11y', mobileSel, mobileMsg);
          highlight.findingSelectors[mobileID] = mobileSel;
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
          var desktopID = highlight.computeFindingID('a11y', desktopSel, desktopMsg);
          highlight.findingSelectors[desktopID] = desktopSel;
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
      if (!iframePage.isVisibleInContext(el, win)) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      var style = win.getComputedStyle(el);
      var selector = iframePage.generateSelectorInContext(el, win);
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
          var touchID = highlight.computeFindingID('a11y', selector, touchMsg);
          highlight.findingSelectors[touchID] = selector;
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
          var zoomID = highlight.computeFindingID('a11y', selector, zoomMsg);
          highlight.findingSelectors[zoomID] = selector;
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
          var readID = highlight.computeFindingID('a11y', selector, readMsg);
          highlight.findingSelectors[readID] = selector;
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

  return {
    detectLayoutIssues: detectLayoutIssues,
    detectOverflowIssues: detectOverflowIssues,
    filterViewportRelevant: filterViewportRelevant,
    detectViewportA11yIssues: detectViewportA11yIssues,
    runResponsiveA11yCheck: runResponsiveA11yCheck
  };
});
