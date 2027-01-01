// agnt's own checks: headings, links, ARIA, keyboard traps and contrast.
window.__devtool_part('accessibility/checks', [
  'accessibility/scoring', 'accessibility/names'
], function(
  scoring, names
) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  // Check heading hierarchy (no skipped levels)
  function checkHeadingHierarchy() {
    var issues = [];
    var headings = pageDom.queryAll('h1, h2, h3, h4, h5, h6');
    var prevLevel = 0;

    for (var i = 0; i < headings.length; i++) {
      var h = headings[i];
      var level = parseInt(h.tagName.charAt(1));

      if (prevLevel > 0 && level > prevLevel + 1) {
        var hSel = utils.generateSelector(h);
        var hMsg = 'Heading level skipped: h' + prevLevel + ' to h' + level;
        var hID = scoring.computeFindingID('heading-skip', hSel, hMsg);
        scoring.registerFinding(hID, hSel);
        issues.push({
          id: hID,
          type: 'heading-skip',
          severity: 'warning',
          impact: 5,
          selector: hSel,
          element: scoring.truncateHtml(h),
          message: hMsg,
          fix: 'Change to h' + (prevLevel + 1) + ' or add intermediate headings',
          wcag: '1.3.1'
        });
      }
      prevLevel = level;
    }

    // Check for missing h1
    var h1s = pageDom.queryAll('h1');
    if (h1s.length === 0) {
      issues.push({
        id: scoring.computeFindingID('missing-h1', 'body', 'Page has no h1 heading'),
        type: 'missing-h1',
        severity: 'error',
        impact: 7,
        selector: 'body',
        message: 'Page has no h1 heading',
        fix: 'Add an h1 heading that describes the page content',
        wcag: '1.3.1'
      });
    } else if (h1s.length > 1) {
      var h1MultiSel = utils.generateSelector(h1s[1]);
      var h1MultiMsg = 'Page has ' + h1s.length + ' h1 headings (should have one)';
      var h1MultiID = scoring.computeFindingID('multiple-h1', h1MultiSel, h1MultiMsg);
      scoring.registerFinding(h1MultiID, h1MultiSel);
      issues.push({
        id: h1MultiID,
        type: 'multiple-h1',
        severity: 'warning',
        impact: 3,
        selector: h1MultiSel,
        element: scoring.truncateHtml(h1s[1]),
        message: h1MultiMsg,
        fix: 'Keep only one h1 as the main page heading',
        wcag: '1.3.1'
      });
    }

    return issues;
  }

  // Check for poor link text
  function checkLinkText() {
    var issues = [];
    var badPhrases = ['click here', 'read more', 'learn more', 'here', 'more', 'link'];
    var links = pageDom.queryAll('a[href]');

    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var text = (link.textContent || '').trim().toLowerCase();

      for (var j = 0; j < badPhrases.length; j++) {
        if (text === badPhrases[j]) {
          var ltSel = utils.generateSelector(link);
          var ltMsg = 'Link text "' + text + '" is not descriptive';
          var ltID = scoring.computeFindingID('non-descriptive-link', ltSel, ltMsg);
          scoring.registerFinding(ltID, ltSel);
          issues.push({
            id: ltID,
            type: 'non-descriptive-link',
            severity: 'warning',
            impact: 4,
            selector: ltSel,
            element: scoring.truncateHtml(link),
            message: ltMsg,
            fix: 'Use descriptive text that indicates the link destination',
            wcag: '2.4.4'
          });
          break;
        }
      }
    }

    return issues;
  }

  // Check for missing skip link
  function checkSkipLink() {
    var issues = [];
    var skipLink = pageDom.query('a[href^="#main"], a[href="#content"], a[href="#maincontent"], .skip-link, .skip-to-content');

    if (!skipLink) {
      var firstLink = pageDom.query('a[href]');
      if (firstLink && !firstLink.href.includes('#')) {
        var skipMsg = 'No skip link to main content found';
        issues.push({
          id: scoring.computeFindingID('missing-skip-link', 'body', skipMsg),
          type: 'missing-skip-link',
          severity: 'warning',
          impact: 5,
          selector: 'body',
          message: skipMsg,
          fix: 'Add a skip link as the first focusable element: <a href="#main">Skip to main content</a>',
          wcag: '2.4.1'
        });
      }
    }

    return issues;
  }

  // Check for ARIA misuse
  function checkAriaMisuse() {
    var issues = [];

    // Check for required ARIA attributes
    var rolesWithRequired = {
      'checkbox': ['aria-checked'],
      'combobox': ['aria-expanded'],
      'slider': ['aria-valuenow', 'aria-valuemin', 'aria-valuemax'],
      'meter': ['aria-valuenow'],
      'progressbar': ['aria-valuenow'],
      'scrollbar': ['aria-controls', 'aria-valuenow'],
      'spinbutton': ['aria-valuenow'],
      'switch': ['aria-checked']
    };

    for (var role in rolesWithRequired) {
      var elements = pageDom.queryAll('[role="' + role + '"]');
      var required = rolesWithRequired[role];

      for (var i = 0; i < elements.length; i++) {
        var el = elements[i];
        for (var j = 0; j < required.length; j++) {
          var attr = required[j];
          if (!el.hasAttribute(attr)) {
            var ariaSel = utils.generateSelector(el);
            var ariaMsg = 'Element with role="' + role + '" missing required ' + attr;
            var ariaID = scoring.computeFindingID('aria-missing-required', ariaSel, ariaMsg);
            scoring.registerFinding(ariaID, ariaSel);
            issues.push({
              id: ariaID,
              type: 'aria-missing-required',
              severity: 'error',
              impact: 7,
              selector: ariaSel,
              element: scoring.truncateHtml(el),
              message: ariaMsg,
              fix: 'Add ' + attr + ' attribute with appropriate value',
              wcag: '4.1.2'
            });
          }
        }
      }
    }

    // Check for aria-hidden on focusable elements
    var hiddenFocusable = pageDom.queryAll('[aria-hidden="true"] a, [aria-hidden="true"] button, [aria-hidden="true"] input');
    for (var k = 0; k < hiddenFocusable.length; k++) {
      var el = hiddenFocusable[k];
      if (!el.disabled && el.tabIndex >= 0) {
        var ahfSel = utils.generateSelector(el);
        var ahfMsg = 'Focusable element inside aria-hidden container';
        var ahfID = scoring.computeFindingID('aria-hidden-focusable', ahfSel, ahfMsg);
        scoring.registerFinding(ahfID, ahfSel);
        issues.push({
          id: ahfID,
          type: 'aria-hidden-focusable',
          severity: 'error',
          impact: 8,
          selector: ahfSel,
          element: scoring.truncateHtml(el),
          message: ahfMsg,
          fix: 'Either remove aria-hidden from container or add tabindex="-1" to this element',
          wcag: '4.1.2'
        });
      }
    }

    return issues;
  }

  // Check for keyboard traps
  function checkKeyboardTraps() {
    var issues = [];
    var modals = pageDom.queryAll('[role="dialog"], [role="alertdialog"], .modal, .popup');

    for (var i = 0; i < modals.length; i++) {
      var modal = modals[i];
      var style = pageDom.computed(modal);

      // Only check visible modals
      if (style.display === 'none' || style.visibility === 'hidden') continue;

      var focusable = modal.querySelectorAll('a, button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
      var hasClose = modal.querySelector('[aria-label*="close"], [aria-label*="dismiss"], .close-button, .btn-close');

      if (focusable.length > 0 && !hasClose) {
        var ktSel = utils.generateSelector(modal);
        var ktMsg = 'Dialog may trap keyboard focus (no close button found)';
        var ktID = scoring.computeFindingID('potential-keyboard-trap', ktSel, ktMsg);
        scoring.registerFinding(ktID, ktSel);
        issues.push({
          id: ktID,
          type: 'potential-keyboard-trap',
          severity: 'warning',
          impact: 8,
          selector: ktSel,
          message: ktMsg,
          fix: 'Ensure dialog has a close button and Escape key handler',
          wcag: '2.1.2'
        });
      }
    }

    return issues;
  }

  // Check color contrast (basic check for visible text)
  function checkColorContrast() {
    var issues = [];
    var textElements = pageDom.queryAll('p, span, a, button, label, h1, h2, h3, h4, h5, h6, li');
    var checked = 0;
    var maxCheck = 50; // Limit for performance

    for (var i = 0; i < textElements.length && checked < maxCheck; i++) {
      var el = textElements[i];
      if (el.offsetParent === null) continue; // Not visible

      var style = pageDom.computed(el);
      var color = style.color;
      var bgColor = style.backgroundColor;

      // Skip transparent backgrounds (would need to check parent)
      if (bgColor === 'rgba(0, 0, 0, 0)' || bgColor === 'transparent') continue;

      var contrast = names.getContrast(color, bgColor);
      var fontSize = parseFloat(style.fontSize);
      var fontWeight = parseInt(style.fontWeight);
      var isLargeText = fontSize >= 18 || (fontSize >= 14 && fontWeight >= 700);
      var required = isLargeText ? 3 : 4.5;

      if (contrast.ratio < required) {
        var ccSel = utils.generateSelector(el);
        var ccMsg = 'Insufficient color contrast: ' + contrast.ratio.toFixed(2) + ':1 (requires ' + required + ':1)';
        var ccID = scoring.computeFindingID('color-contrast', ccSel, ccMsg);
        scoring.registerFinding(ccID, ccSel);
        issues.push({
          id: ccID,
          type: 'color-contrast',
          severity: 'error',
          impact: 7,
          selector: ccSel,
          element: scoring.truncateHtml(el),
          message: ccMsg,
          fix: 'Increase contrast between text (' + color + ') and background (' + bgColor + ')',
          wcag: '1.4.3',
          contrast: contrast.ratio,
          required: required
        });
      }
      checked++;
    }

    return issues;
  }

  return {
    checkHeadingHierarchy: checkHeadingHierarchy,
    checkLinkText: checkLinkText,
    checkSkipLink: checkSkipLink,
    checkAriaMisuse: checkAriaMisuse,
    checkKeyboardTraps: checkKeyboardTraps,
    checkColorContrast: checkColorContrast
  };
});
