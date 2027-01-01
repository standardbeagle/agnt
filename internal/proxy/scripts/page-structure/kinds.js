// The kinds of box, their colors and the limits of one analysis.
window.__devtool_part('page-structure/kinds', [], function() {
  'use strict';

  var MAX_NODES = 500;          // outline entries; more are counted, not listed
  var MAX_WALK_DEPTH = 1024;    // a DOM deeper than this is pathological
  var MAX_ANCESTORS = 12;       // elementContext: listed ancestors (nearest first)
  var MAX_CHILDREN = 8;         // elementContext: listed children
  var TEXT_MAX_TREE_LINES = 120;
  var VALUE_MAX = 40;

  var SECTIONING = /^(header|nav|main|aside|footer|section|article|form|dialog|table|ul|ol|menu|fieldset|figure|details)$/;
  var NOT_BOXES = /^(head|script|style|link|meta|template|noscript|br|wbr|title|base|source|track)$/;
  var BLOCKISH = /^(block|flow-root|list-item|flex|grid|table|inline-block|inline-flex|inline-grid|table-cell|table-row|table-row-group|table-header-group|table-footer-group|table-caption)$/;

  // Kind colours: one table for the page overlay and the panel legend.
  function tok(name, fallback) {
    var t = window.__devtoolTokens && window.__devtoolTokens.color;
    return (t && t[name]) || fallback;
  }
  var KINDS = [
    { kind: 'problem', label: 'Problem', color: tok('error', '#ef4444') },
    { kind: 'containing-block', label: 'Containing block', color: tok('warning', '#f59e0b') },
    { kind: 'stacking', label: 'Stacking context', color: tok('chaos', '#c026d3') },
    { kind: 'positioned', label: 'Positioned', color: tok('info', '#3b82f6') },
    { kind: 'scroll', label: 'Scroll / clip', color: tok('agent', '#0891b2') },
    { kind: 'layout', label: 'Flex / grid', color: tok('success', '#22c55e') }
  ];
  var KIND_COLOR = {};
  KINDS.forEach(function(k) { KIND_COLOR[k.kind] = k.color; });
  KIND_COLOR.clip = KIND_COLOR.scroll;

  return {
    MAX_NODES: MAX_NODES,
    MAX_WALK_DEPTH: MAX_WALK_DEPTH,
    MAX_ANCESTORS: MAX_ANCESTORS,
    MAX_CHILDREN: MAX_CHILDREN,
    TEXT_MAX_TREE_LINES: TEXT_MAX_TREE_LINES,
    VALUE_MAX: VALUE_MAX,
    SECTIONING: SECTIONING,
    NOT_BOXES: NOT_BOXES,
    BLOCKISH: BLOCKISH,
    KINDS: KINDS,
    KIND_COLOR: KIND_COLOR
  };
});
