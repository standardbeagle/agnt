// page-structure.js: window.__devtool_page_structure, the page broken into its
// container box hierarchy. (This leading comment keeps wrapModule from merging
// the IIFE into the shared bundle scope.)
//
// analyze() walks the host page (through window.__devtool_page, so agnt's own
// UI is never part of it) and returns an outline of the meaningful containers:
// positioned elements, containing blocks, stacking contexts, scroll and clip
// containers, flex/grid containers, sectioning elements and block containers
// that hold two or more boxes. Runs of trivial wrappers between two kept boxes
// fold into the child's `wrappers` count. Each kept box carries tags naming
// what it starts and the removable cause. The stacking-context causes come
// from utils.stackingContextTriggers and the containing-block causes from
// utils.containingBlockTrap: the same lists layout.findStackingContexts and
// inspection.getStacking use, so the three never disagree.
//
// Problems are layout.diagnose()'s findings plus layout.findOverlaps(), each
// attached to the boxes it names. The walk is bounded by layout's shared
// budget (limits.maxElements) and the outline by MAX_NODES; both report
// `capped` so truncation is never silent.
//
// Return values hold selectors and plain numbers, never DOM nodes. The last
// analysis keeps its elements privately so highlight(id) / show() can draw
// them; those draw into agnt's own mount (pageDom.agntRoot()).
//
// elementContext(el) is the same reading for one element: its ancestor chain
// up to <body> (trivial wrappers folded, the containing block and nearest
// stacking context marked) and a summary of its direct children. The element
// picker attaches it, so the AI gets where an element sits, not just its name.
//
// format(), formatElementContext() and breadcrumb() are pure: they turn a
// result into the compact text the AI receives, and work in any frame.
window.__devtool_part('page-structure', [
  'page-structure/shared', 'page-structure/kinds', 'page-structure/analysis', 'page-structure/text',
  'page-structure/drawing'
], function(
  shared, kinds, analysis, text, drawing
) {
  'use strict';

  window.__devtool_page_structure = {
    analyze: analysis.analyze,
    format: text.format,
    elementContext: text.elementContext,
    formatElementContext: text.formatElementContext,
    breadcrumb: text.breadcrumb,
    highlight: drawing.highlight,
    select: drawing.select,
    show: drawing.show,
    isShowing: function() { return drawing.overlay.showing; },
    clear: drawing.clear,
    last: function() { return shared.last.result; },
    kinds: kinds.KINDS.map(function(k) { return { kind: k.kind, label: k.label, color: k.color }; })
  };
});

window.__devtool_part.start();
