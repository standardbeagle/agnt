// Design library extraction (P1.4, docs/design/2026-12-16-design-library.md).
//
// window.__devtool_designlib.extract() reads ONE rendered page and returns
// what the design library aggregates across pages:
//
//   tokens      every colour (by role), font family, text style (family, size,
//               weight, line height), spacing, radius and shadow value in use,
//               with how many visible elements use it and up to two example
//               selectors per value (the "where to fix it" for an outlier);
//   components  repeated UI pieces (buttons, inputs, cards, badges, nav, ...)
//               fingerprinted by structure (the family) and by style (the
//               variant), with a count, an example selector and its rect;
//   links       the page's same-origin links, which the crawl follows;
//   vars        the page's CSS custom properties, so tokens keep the site's
//               own names.
//
// The page is read through window.__devtool_page, so agnt's own UI is never
// part of the library, and from the chrome shell it reads the content frame.
// Page text is not collected: no element text, only the document title.
//
// Budgets: at most MAX_NODES elements are styled (document order, so the top
// of a long page wins), MAX_COMPONENTS variants, MAX_LINKS links. A reading
// that hit one says so in `truncated` and carries the true totals
// (elements_total, components_total, links_total), so the library can say
// "read 15,000 of 23,410 elements" instead of passing a sample off as the page.
window.__devtool_part('design-lib', [
  'design-lib/css-values', 'design-lib/page-fonts', 'design-lib/component-kind', 'design-lib/copies',
  'design-lib/selectors', 'design-lib/reading', 'design-lib/settling'
], function(
  cssValues, pageFonts, componentKind, copies, selectors, reading, settling
) {
  'use strict';

  window.__devtool_designlib = {
    version: 1,
    extract: reading.extract, // {walk: true}: a promise of {obs, moving}, see readWalk
    resolve: selectors.resolve,
    familyAt: pageFonts.familyAt,
    styleFor: componentKind.styleFor,
    settle: settling.settle,
    settleAndExtract: settling.settleAndExtract,
    shotRect: settling.shotRect,
    shotRectPainted: settling.shotRectPainted,
    snapshot: copies.snapshot,
    _colorHex: cssValues.colorHex
  };
});

window.__devtool_part.start();
