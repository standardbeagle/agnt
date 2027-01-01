// The audit without axe-core.
window.__devtool_part('accessibility/basic-audit', [
  'accessibility/scoring', 'accessibility/names', 'accessibility/checks'
], function(
  scoring, names, checks
) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  // Basic accessibility audit (fallback when axe-core unavailable)
  // Overhauled to match action-oriented output schema
  function runBasicAudit(options) {
    options = options || {};

    var fixable = [];
    var informational = [];
    var checksRun = [];

    // Check 1: Images without alt
    checksRun.push('image-alt');
    var images = pageDom.queryAll('img');
    for (var i = 0; i < images.length; i++) {
      var img = images[i];
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(img)) continue;
      if (!img.alt && !img.getAttribute('role')) {
        var imgSel = utils.generateSelector(img);
        var imgMsg = 'Image missing alt attribute';
        var imgID = scoring.computeFindingID('missing-alt', imgSel, imgMsg);
        scoring.registerFinding(imgID, imgSel);
        fixable.push({
          id: imgID,
          type: 'missing-alt',
          severity: 'error',
          impact: 9,
          selector: imgSel,
          element: scoring.truncateHtml(img),
          message: imgMsg,
          fix: 'Add alt="[description of image]" attribute',
          wcag: '1.1.1'
        });
      }
    }

    // Check 2: Form inputs without labels
    checksRun.push('input-label');
    var inputs = pageDom.queryAll('input, select, textarea');
    for (var j = 0; j < inputs.length; j++) {
      var input = inputs[j];
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(input)) continue;
      if (input.type === 'hidden' || input.type === 'submit' || input.type === 'button') continue;

      var hasLabel = input.getAttribute('aria-label') ||
                     input.getAttribute('aria-labelledby') ||
                     input.getAttribute('placeholder') ||
                     (input.id && pageDom.query('label[for="' + input.id + '"]')) ||
                     input.closest('label');

      if (!hasLabel) {
        var inputSel = utils.generateSelector(input);
        var inputMsg = 'Form input missing label';
        var inputID = scoring.computeFindingID('missing-label', inputSel, inputMsg);
        scoring.registerFinding(inputID, inputSel);
        fixable.push({
          id: inputID,
          type: 'missing-label',
          severity: 'error',
          impact: 8,
          selector: inputSel,
          element: scoring.truncateHtml(input),
          message: inputMsg,
          fix: 'Add a <label> element or aria-label attribute',
          wcag: '1.3.1'
        });
      }
    }

    // Check 3: Buttons without accessible names
    checksRun.push('button-name');
    var buttons = pageDom.queryAll('button, [role="button"]');
    for (var k = 0; k < buttons.length; k++) {
      var btn = buttons[k];
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(btn)) continue;
      var name = names.getAccessibleName(btn);
      if (!name) {
        var btnSel = utils.generateSelector(btn);
        var btnMsg = 'Button missing accessible name';
        var btnID = scoring.computeFindingID('missing-button-name', btnSel, btnMsg);
        scoring.registerFinding(btnID, btnSel);
        fixable.push({
          id: btnID,
          type: 'missing-button-name',
          severity: 'error',
          impact: 8,
          selector: btnSel,
          element: scoring.truncateHtml(btn),
          message: btnMsg,
          fix: 'Add text content, aria-label, or title attribute',
          wcag: '4.1.2'
        });
      }
    }

    // Check 4: Empty links
    checksRun.push('link-content');
    var links = pageDom.queryAll('a[href]');
    for (var l = 0; l < links.length; l++) {
      var link = links[l];
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(link)) continue;
      var linkText = (link.textContent || '').trim();
      var linkName = names.getAccessibleName(link);
      if (!linkName && !linkText) {
        var elSel = utils.generateSelector(link);
        var elMsg = 'Link has no text content';
        var elID = scoring.computeFindingID('empty-link', elSel, elMsg);
        scoring.registerFinding(elID, elSel);
        fixable.push({
          id: elID,
          type: 'empty-link',
          severity: 'error',
          impact: 7,
          selector: elSel,
          element: scoring.truncateHtml(link),
          message: elMsg,
          fix: 'Add descriptive text or aria-label',
          wcag: '2.4.4'
        });
      }
    }

    // Check 5: Heading hierarchy
    checksRun.push('heading-order');
    fixable = fixable.concat(checks.checkHeadingHierarchy());

    // Check 6: Link text quality
    checksRun.push('link-text');
    fixable = fixable.concat(checks.checkLinkText());

    // Check 7: Skip link
    checksRun.push('skip-link');
    fixable = fixable.concat(checks.checkSkipLink());

    // Check 8: ARIA misuse
    checksRun.push('aria-required');
    fixable = fixable.concat(checks.checkAriaMisuse());

    // Check 9: Keyboard traps
    checksRun.push('keyboard-trap');
    fixable = fixable.concat(checks.checkKeyboardTraps());

    // Check 10: Color contrast
    checksRun.push('color-contrast');
    fixable = fixable.concat(checks.checkColorContrast());

    // Add informational items
    var focusableCount = pageDom.queryAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])').length;
    var focusableMsg = focusableCount + ' focusable elements found';
    informational.push({
      id: scoring.computeFindingID('focusable-count', 'document', focusableMsg),
      type: 'focusable-count',
      severity: 'info',
      message: focusableMsg,
      context: { count: focusableCount }
    });

    var landmarkCount = pageDom.queryAll('header, nav, main, aside, footer, [role="banner"], [role="navigation"], [role="main"], [role="complementary"], [role="contentinfo"]').length;
    var landmarkMsg = landmarkCount + ' landmark regions found';
    informational.push({
      id: scoring.computeFindingID('landmark-count', 'document', landmarkMsg),
      type: 'landmark-count',
      severity: 'info',
      message: landmarkMsg,
      context: { count: landmarkCount }
    });

    // Calculate score and grade
    var allIssues = fixable.concat(informational);
    var score = scoring.calculateScore(fixable);
    var grade = scoring.getGrade(score);

    // Generate summary and actions
    var summary = scoring.generateSummary(fixable, informational, checksRun.length);
    var actions = scoring.generateActions(fixable);

    // Build stats
    var stats = {
      errors: fixable.filter(function(i) { return i.severity === 'error'; }).length,
      warnings: fixable.filter(function(i) { return i.severity === 'warning'; }).length,
      info: informational.length,
      fixable: fixable.length,
      informational: informational.length
    };

    return {
      mode: 'basic',
      summary: summary,
      score: score,
      grade: grade,
      checkedAt: new Date().toISOString(),
      checksRun: checksRun,
      fixable: fixable,
      informational: informational,
      actions: actions,
      stats: stats
    };
  }

  return {
    runBasicAudit: runBasicAudit
  };
});
