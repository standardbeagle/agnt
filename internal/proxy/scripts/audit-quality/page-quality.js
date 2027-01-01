// The audit of one page's markup, metadata and links.
window.__devtool_part('audit-quality/page-quality', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  // Shared audit helpers (audit-utils.js): stable FNV-1a finding ids, the
  // shared window.__devtool.audit.findingSelectors highlight registry, and the
  // canonical A-F grade scale.
  function computeFindingID(type, selector, message) {
    return window.__devtool_audit_utils.computeFindingID(type, selector, message);
  }

  function registerFinding(id, selector) {
    window.__devtool_audit_utils.registerFinding(id, selector);
  }

  // Options:
  //   detailLevel: 'summary' | 'compact' (default) | 'full'
  //   maxIssues: number (default: 20)
  //   raw: boolean - if true, returns verbose detailed format (default: false, returns AI-optimized format)
  function auditPageQuality(options) {
    options = options || {};
    var detailLevel = options.detailLevel || 'compact';
    var maxIssues = options.maxIssues || 20;
    var raw = options.raw === true; // Default: false (AI-optimized format)

    // Initialize tracking arrays
    var fixable = [];
    var informational = [];
    var checksRun = [];
    var actions = [];
    var score = 100;

    // Helper to get meta tag content
    function getMetaContent(name, property) {
      var selector = property ? 'meta[property="' + name + '"]' : 'meta[name="' + name + '"]';
      var meta = pageDom.query(selector);
      return meta ? meta.getAttribute('content') : null;
    }

    // Helper to calculate grade from score — canonical shared A-F scale
    // (the old A+/A- band scale diverged from every other audit).
    function calculateGrade(s) {
      return window.__devtool_audit_utils.calculateGrade(s);
    }

    // === META TAG ANALYSIS ===
    checksRun.push('meta-tags');
    var meta = {};

    // Title analysis
    var title = document.title || '';
    var titleLength = title.length;
    var titleOptimal = titleLength >= 50 && titleLength <= 60;
    meta.title = {
      value: title,
      length: titleLength,
      optimal: titleOptimal
    };

    if (!title) {
      score -= 10;
      var titleMissingMsg = 'Add a descriptive page title';
      fixable.push({
        id: computeFindingID('missing-title', 'head > title', titleMissingMsg),
        type: 'missing-title',
        severity: 'error',
        impact: 10,
        fix: titleMissingMsg
      });
      actions.push(titleMissingMsg);
    } else if (titleLength < 30) {
      score -= 3;
      var titleShortMsg = 'Title is ' + titleLength + ' chars (optimal: 50-60)';
      informational.push({
        id: computeFindingID('title-length', 'head > title', titleShortMsg),
        type: 'title-length',
        severity: 'info',
        message: titleShortMsg,
        current: titleLength,
        optimal: '50-60'
      });
    } else if (titleLength > 60) {
      score -= 2;
      meta.title.issue = 'too long';
      var titleLongMsg = 'Title is ' + titleLength + ' chars (optimal: 50-60)';
      informational.push({
        id: computeFindingID('title-length', 'head > title', titleLongMsg),
        type: 'title-length',
        severity: 'info',
        message: titleLongMsg,
        current: titleLength,
        optimal: '50-60'
      });
      actions.push('Shorten title from ' + titleLength + ' to 50-60 characters');
    }

    // Description analysis
    var description = getMetaContent('description');
    if (description) {
      var descLength = description.length;
      var descOptimal = descLength >= 150 && descLength <= 160;
      meta.description = {
        value: description,
        length: descLength,
        optimal: descOptimal
      };

      if (descLength < 120) {
        score -= 2;
        meta.description.issue = 'too short';
        var descShortMsg = 'Meta description is ' + descLength + ' chars (optimal: 150-160)';
        informational.push({
          id: computeFindingID('meta-description-length', 'meta[name="description"]', descShortMsg),
          type: 'meta-description-length',
          severity: 'info',
          message: descShortMsg,
          current: descLength,
          optimal: '150-160'
        });
      } else if (descLength > 160) {
        score -= 2;
        meta.description.issue = 'too long';
        var descLongMsg = 'Meta description is ' + descLength + ' chars (optimal: 150-160)';
        informational.push({
          id: computeFindingID('meta-description-length', 'meta[name="description"]', descLongMsg),
          type: 'meta-description-length',
          severity: 'info',
          message: descLongMsg,
          current: descLength,
          optimal: '150-160'
        });
        actions.push('Shorten meta description from ' + descLength + ' to 150-160 characters');
      }
    } else {
      score -= 5;
      meta.description = { present: false };
      var descMissingMsg = 'Add meta description (150-160 chars)';
      fixable.push({
        id: computeFindingID('missing-description', 'meta[name="description"]', descMissingMsg),
        type: 'missing-description',
        severity: 'warning',
        impact: 5,
        fix: descMissingMsg
      });
      actions.push(descMissingMsg);
    }

    // Canonical URL
    var canonical = pageDom.query('link[rel="canonical"]');
    if (canonical) {
      var canonicalUrl = canonical.href;
      var selfReferencing = canonicalUrl === window.location.href;
      meta.canonical = {
        present: true,
        value: canonicalUrl,
        selfReferencing: selfReferencing
      };
      if (!selfReferencing) {
        informational.push({
          id: computeFindingID('canonical-external', 'link[rel="canonical"]', 'Canonical URL points to different page'),
          type: 'canonical-external',
          severity: 'info',
          message: 'Canonical URL points to different page',
          canonical: canonicalUrl,
          current: window.location.href
        });
      }
    } else {
      score -= 3;
      meta.canonical = { present: false };
      var canonicalMissingMsg = 'Add canonical link tag';
      fixable.push({
        id: computeFindingID('missing-canonical', 'link[rel="canonical"]', canonicalMissingMsg),
        type: 'missing-canonical',
        severity: 'warning',
        impact: 3,
        fix: canonicalMissingMsg
      });
      actions.push(canonicalMissingMsg);
    }

    // Robots meta
    var robots = getMetaContent('robots');
    if (robots) {
      meta.robots = { present: true, value: robots };
      if (robots.indexOf('noindex') !== -1) {
        informational.push({
          id: computeFindingID('robots-noindex', 'meta[name="robots"]', 'Page is set to noindex'),
          type: 'robots-noindex',
          severity: 'info',
          message: 'Page is set to noindex'
        });
      }
    } else {
      meta.robots = { present: false };
    }

    // Viewport
    var viewport = getMetaContent('viewport');
    if (viewport) {
      meta.viewport = { present: true, value: viewport };
    } else {
      score -= 8;
      meta.viewport = { present: false };
      var viewportMsg = 'Add viewport meta tag: <meta name="viewport" content="width=device-width, initial-scale=1">';
      fixable.push({
        id: computeFindingID('missing-viewport', 'meta[name="viewport"]', viewportMsg),
        type: 'missing-viewport',
        severity: 'error',
        impact: 8,
        fix: viewportMsg
      });
      actions.push('Add viewport meta tag for mobile optimization');
    }

    // Hreflang
    var hreflangLinks = pageDom.queryAll('link[rel="alternate"][hreflang]');
    if (hreflangLinks.length > 0) {
      var hreflangLangs = [];
      for (var i = 0; i < hreflangLinks.length; i++) {
        hreflangLangs.push(hreflangLinks[i].getAttribute('hreflang'));
      }
      meta.hreflang = { present: true, count: hreflangLinks.length, languages: hreflangLangs };
    } else {
      meta.hreflang = { present: false };
    }

    // === OPEN GRAPH TAGS ===
    checksRun.push('open-graph');
    var ogTags = ['og:title', 'og:description', 'og:image', 'og:url', 'og:type'];
    var ogPresent = [];
    var ogMissing = [];

    for (var j = 0; j < ogTags.length; j++) {
      if (getMetaContent(ogTags[j], true)) {
        ogPresent.push(ogTags[j]);
      } else {
        ogMissing.push(ogTags[j]);
      }
    }

    var openGraph = {
      complete: ogMissing.length === 0,
      present: ogPresent,
      missing: ogMissing
    };

    if (ogMissing.length > 0) {
      var ogImpact = Math.min(ogMissing.length * 2, 8);
      score -= ogImpact;
      var ogMsg = 'Add Open Graph meta tags: ' + ogMissing.join(', ');
      fixable.push({
        id: computeFindingID('missing-og-tags', 'meta[property]', ogMsg),
        type: 'missing-og-tags',
        severity: 'warning',
        impact: ogImpact,
        missing: ogMissing,
        fix: ogMsg
      });
      actions.push('Add Open Graph meta tags for social sharing (' + ogMissing.join(', ') + ')');
    }

    // === TWITTER CARD TAGS ===
    checksRun.push('twitter-card');
    var twitterTags = ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'];
    var twitterPresent = [];
    var twitterMissing = [];

    for (var k = 0; k < twitterTags.length; k++) {
      if (getMetaContent(twitterTags[k])) {
        twitterPresent.push(twitterTags[k]);
      } else {
        twitterMissing.push(twitterTags[k]);
      }
    }

    var twitterCard = {
      complete: twitterMissing.length === 0,
      present: twitterPresent,
      missing: twitterMissing
    };

    if (twitterMissing.length > 0) {
      var twitterImpact = Math.min(twitterMissing.length * 2, 6);
      score -= twitterImpact;
      var twitterMsg = 'Add Twitter Card meta tags: ' + twitterMissing.join(', ');
      fixable.push({
        id: computeFindingID('missing-twitter-tags', 'meta[name^="twitter:"]', twitterMsg),
        type: 'missing-twitter-tags',
        severity: 'warning',
        impact: twitterImpact,
        missing: twitterMissing,
        fix: twitterMsg
      });
      actions.push('Add Twitter Card meta tags (' + twitterMissing.join(', ') + ')');
    }

    // === STRUCTURED DATA ===
    checksRun.push('structured-data');
    var jsonLdScripts = pageDom.queryAll('script[type="application/ld+json"]');
    var structuredData = {
      present: jsonLdScripts.length > 0,
      types: [],
      valid: true
    };

    if (jsonLdScripts.length > 0) {
      for (var l = 0; l < jsonLdScripts.length; l++) {
        try {
          var jsonLd = JSON.parse(jsonLdScripts[l].textContent);
          if (jsonLd['@type']) {
            structuredData.types.push(jsonLd['@type']);
          } else if (jsonLd['@graph']) {
            for (var m = 0; m < jsonLd['@graph'].length; m++) {
              if (jsonLd['@graph'][m]['@type']) {
                structuredData.types.push(jsonLd['@graph'][m]['@type']);
              }
            }
          }
        } catch (e) {
          structuredData.valid = false;
          var sdInvalidMsg = 'Fix malformed JSON-LD structured data';
          fixable.push({
            id: computeFindingID('invalid-structured-data', 'script[type="application/ld+json"]', sdInvalidMsg),
            type: 'invalid-structured-data',
            severity: 'error',
            impact: 5,
            fix: sdInvalidMsg
          });
          actions.push(sdInvalidMsg);
          score -= 5;
        }
      }
    } else {
      var sdMissingMsg = 'No JSON-LD structured data found (recommended for rich results)';
      informational.push({
        id: computeFindingID('missing-structured-data', 'script[type="application/ld+json"]', sdMissingMsg),
        type: 'missing-structured-data',
        severity: 'info',
        message: sdMissingMsg
      });
    }

    // === CONTENT ANALYSIS ===
    checksRun.push('content-quality');

    // Heading hierarchy
    var headings = pageDom.queryAll('h1, h2, h3, h4, h5, h6');
    var headingLevels = [];
    var headingValid = true;
    var previousLevel = 0;

    for (var n = 0; n < headings.length; n++) {
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(headings[n])) continue;
      var level = parseInt(headings[n].tagName.substring(1));
      headingLevels.push('h' + level);

      if (previousLevel > 0 && level > previousLevel + 1) {
        headingValid = false;
      }
      previousLevel = level;
    }

    var h1Count = pageDom.queryAll('h1').length;
    if (h1Count === 0) {
      score -= 5;
      var h1MissingMsg = 'Add H1 heading to page';
      fixable.push({
        id: computeFindingID('missing-h1', 'h1', h1MissingMsg),
        type: 'missing-h1',
        severity: 'warning',
        impact: 5,
        fix: h1MissingMsg
      });
      actions.push(h1MissingMsg);
    } else if (h1Count > 1) {
      score -= 2;
      var h1MultiMsg = 'Multiple H1 headings found (' + h1Count + ')';
      informational.push({
        id: computeFindingID('multiple-h1', 'h1', h1MultiMsg),
        type: 'multiple-h1',
        severity: 'info',
        message: h1MultiMsg,
        count: h1Count
      });
    }

    if (!headingValid) {
      score -= 3;
      var headingMsg = 'Fix heading hierarchy (no skipped levels)';
      fixable.push({
        id: computeFindingID('heading-hierarchy', 'h1,h2,h3,h4,h5,h6', headingMsg),
        type: 'heading-hierarchy',
        severity: 'warning',
        impact: 3,
        fix: headingMsg
      });
      actions.push(headingMsg);
    }

    // Alt text coverage
    var images = pageDom.queryAll('img');
    var imagesWithAlt = pageDom.queryAll('img[alt]');
    var altCoverage = images.length > 0 ? Math.round((imagesWithAlt.length / images.length) * 100) : 100;
    var missingAlt = images.length - imagesWithAlt.length;

    if (missingAlt > 0) {
      var altImpact = Math.min(missingAlt * 2, 10);
      score -= altImpact;
      var altSel = 'img:not([alt])';
      var altMsg = 'Add descriptive alt text to ' + missingAlt + ' image' + (missingAlt > 1 ? 's' : '');
      var altID = computeFindingID('missing-alt', altSel, altMsg);
      registerFinding(altID, altSel);
      fixable.push({
        id: altID,
        type: 'missing-alt',
        severity: 'warning',
        impact: altImpact,
        selector: altSel,
        count: missingAlt,
        fix: altMsg
      });
      actions.push('Add alt text to ' + missingAlt + ' image' + (missingAlt > 1 ? 's' : ''));
    }

    // Link text quality
    var links = pageDom.queryAll('a[href]');
    var genericTerms = ['click here', 'read more', 'learn more', 'more', 'here', 'link', 'click'];
    var genericLinks = [];

    for (var p = 0; p < links.length; p++) {
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(links[p])) continue;
      var linkText = (links[p].textContent || '').trim().toLowerCase();
      for (var q = 0; q < genericTerms.length; q++) {
        if (linkText === genericTerms[q]) {
          genericLinks.push(linkText);
          break;
        }
      }
    }

    if (genericLinks.length > 0) {
      var linkImpact = Math.min(genericLinks.length, 5);
      score -= linkImpact;
      var linkMsg = 'Improve generic link text (' + genericLinks.length + ' instance' + (genericLinks.length > 1 ? 's' : '') + ')';
      var linkSel = 'a[href]';
      var linkID = computeFindingID('generic-link-text', linkSel, linkMsg);
      registerFinding(linkID, linkSel);
      fixable.push({
        id: linkID,
        type: 'generic-link-text',
        severity: 'warning',
        impact: linkImpact,
        selector: linkSel,
        count: genericLinks.length,
        fix: linkMsg
      });
      actions.push(linkMsg);
    }

    // Content-to-code ratio (rough estimate)
    // Measured on the page's own markup: agnt's injected host is not page code.
    var pageClone = pageDom.cleanClone();
    var pageBody = pageClone && pageClone.querySelector('body');
    var bodyText = ((pageBody && pageBody.textContent) || '').trim();
    var textLength = bodyText.length;
    var htmlLength = pageClone ? pageClone.outerHTML.length : 0;
    var contentRatio = htmlLength > 0 ? Math.round((textLength / htmlLength) * 100) : 0;

    if (contentRatio < 10 && textLength > 100) {
      score -= 3;
      var ratioMsg = 'Low content-to-code ratio (' + contentRatio + '%)';
      informational.push({
        id: computeFindingID('low-content-ratio', 'body', ratioMsg),
        type: 'low-content-ratio',
        severity: 'info',
        message: ratioMsg,
        ratio: contentRatio
      });
    }

    var contentAnalysis = {
      headingStructure: {
        valid: headingValid,
        levels: headingLevels
      },
      altTextCoverage: {
        total: images.length,
        withAlt: imagesWithAlt.length,
        percentage: altCoverage
      },
      linkTextQuality: {
        total: links.length,
        generic: genericLinks.length,
        genericLinks: genericLinks.slice(0, 10)
      },
      contentToCodeRatio: contentRatio
    };

    // === TECHNICAL SEO ===
    checksRun.push('technical-seo');

    // Language attribute
    if (!pageDom.html().lang) {
      score -= 4;
      var langMsg = 'Add lang attribute to <html> element';
      fixable.push({
        id: computeFindingID('missing-lang', 'html', langMsg),
        type: 'missing-lang',
        severity: 'warning',
        impact: 4,
        fix: langMsg
      });
      actions.push(langMsg);
    }

    // Crawlable links
    var uncrawlableLinks = pageDom.queryAll('a[href^="javascript:"], a[href="#"]');
    var totalUncrawlable = uncrawlableLinks.length;

    if (totalUncrawlable > 0) {
      var crawlImpact = Math.min(totalUncrawlable, 5);
      score -= crawlImpact;
      var crawlSel = 'a[href^="javascript:"], a[href="#"]';
      var crawlMsg = 'Replace ' + totalUncrawlable + ' non-crawlable link' + (totalUncrawlable > 1 ? 's' : '') + ' with proper URLs';
      var crawlID = computeFindingID('uncrawlable-links', crawlSel, crawlMsg);
      registerFinding(crawlID, crawlSel);
      fixable.push({
        id: crawlID,
        type: 'uncrawlable-links',
        severity: 'warning',
        impact: crawlImpact,
        selector: crawlSel,
        count: totalUncrawlable,
        fix: crawlMsg
      });
      actions.push(crawlMsg);
    }

    // Image optimization hints
    var webpImages = pageDom.queryAll('img[src$=".webp"]');
    var lazyImages = pageDom.queryAll('img[loading="lazy"]');
    var lazyPercentage = images.length > 0 ? Math.round((lazyImages.length / images.length) * 100) : 0;

    if (images.length > 5 && lazyPercentage < 50) {
      var lazyMsg = 'Only ' + lazyPercentage + '% of images use lazy loading';
      informational.push({
        id: computeFindingID('low-lazy-loading', 'img', lazyMsg),
        type: 'low-lazy-loading',
        severity: 'info',
        message: lazyMsg,
        percentage: lazyPercentage
      });
    }

    // === CALCULATE FINAL SCORE AND GRADE ===
    score = Math.max(0, Math.min(100, score));
    var grade = calculateGrade(score);

    // Build summary
    var summaryParts = ['SEO score ' + score + '/100'];
    if (ogMissing.length > 0) {
      summaryParts.push('Missing OG tags: ' + ogMissing.join(', '));
    }
    if (missingAlt > 0) {
      summaryParts.push(missingAlt + ' image' + (missingAlt > 1 ? 's' : '') + ' without alt');
    }
    if (genericLinks.length > 0) {
      summaryParts.push(genericLinks.length + ' generic link' + (genericLinks.length > 1 ? 's' : ''));
    }
    var summary = summaryParts.join('. ');

    // Build stats
    var stats = {
      errors: fixable.filter(function(f) { return f.severity === 'error'; }).length,
      warnings: fixable.filter(function(f) { return f.severity === 'warning'; }).length,
      info: informational.length,
      fixable: fixable.length,
      informational: informational.length
    };

    // === AI-OPTIMIZED RESPONSE (DEFAULT) ===
    // Returns grouped data for AI to generate context-aware SEO recommendations
    if (!raw) {
      // Collect missing elements for AI to generate content
      var missingElements = [];
      if (!meta.title.value) missingElements.push('title');
      if (!meta.description.value) missingElements.push('meta description');
      if (!meta.canonical) missingElements.push('canonical URL');
      missingElements = missingElements.concat(ogMissing.map(function(t) { return 'og:' + t; }));
      if (!twitterCard.present) missingElements.push('Twitter card tags');

      // Images needing alt text
      var imagesNeedingAlt = [];
      var imgElements = pageDom.queryAll('img:not([alt])');
      for (var ia = 0; ia < Math.min(imgElements.length, 10); ia++) {
        var img = imgElements[ia];
        // Skip agnt/devtool UI elements
        if (utils.isDevtoolElement && utils.isDevtoolElement(img)) continue;
        imagesNeedingAlt.push({
          src: (img.src || '').split('/').pop().split('?')[0] || 'unknown',
          context: img.parentElement ? img.parentElement.tagName.toLowerCase() : 'body'
        });
      }

      return {
        audit: 'seo',
        summary: summary,
        score: score,
        grade: grade,
        checkedAt: new Date().toISOString(),
        stats: stats,
        // Raw data for AI interpretation
        raw: {
          // Current meta values for AI to improve
          currentMeta: {
            title: meta.title.value || null,
            titleLength: meta.title.length,
            description: meta.description ? meta.description.value : null,
            descriptionLength: meta.description ? meta.description.length : 0
          },
          // What's missing for AI to generate
          missingElements: missingElements,
          // Open Graph status
          openGraph: {
            present: ogPresent,
            missing: ogMissing
          },
          // Content for AI to understand page context
          pageContent: {
            headingStructure: contentAnalysis.headingStructure,
            firstH1: pageDom.query('h1') ? pageDom.query('h1').textContent.trim().substring(0, 100) : null,
            bodyTextSample: bodyText.substring(0, 500)
          },
          // Images needing descriptions
          imagesNeedingAlt: imagesNeedingAlt,
          // Links that need fixing
          genericLinkCount: genericLinks.length,
          uncrawlableLinkCount: totalUncrawlable,
          // Structured data status
          hasStructuredData: structuredData.present
        },
        // Hints for AI - what to look for in codebase
        automationHints: {
          lookFor: [
            'page templates or layouts with meta tag placeholders',
            'SEO configuration files or CMS settings',
            'image alt text patterns in existing code',
            'structured data templates (JSON-LD)'
          ],
          suggestionsNeeded: [
            missingElements.length > 0 ? 'content for ' + missingElements.length + ' missing meta elements' : null,
            imagesNeedingAlt.length > 0 ? 'alt text for ' + imagesNeedingAlt.length + ' images' : null,
            genericLinks.length > 0 ? 'descriptive text for ' + genericLinks.length + ' generic links' : null,
            !structuredData.present ? 'JSON-LD structured data for page' : null
          ].filter(Boolean)
        }
      };
    }

    // === RAW RESPONSE (raw: true) ===
    // Returns verbose detailed format with all issues and context
    var response = {
      summary: summary,
      score: score,
      grade: grade,
      checkedAt: new Date().toISOString(),
      checksRun: checksRun,
      meta: meta,
      openGraph: openGraph,
      twitterCard: twitterCard,
      structuredData: structuredData,
      contentAnalysis: contentAnalysis,
      stats: stats
    };

    // Add fixable and informational based on detail level
    if (detailLevel === 'summary') {
      // Summary: just counts
      response.fixableCount = fixable.length;
      response.informationalCount = informational.length;
      response.actionCount = actions.length;
    } else {
      // Compact and full: include arrays
      response.fixable = fixable;
      response.informational = informational;
      response.actions = actions;
    }

    return response;
  }

  return {
    auditPageQuality: auditPageQuality
  };
});
