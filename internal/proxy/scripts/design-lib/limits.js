// How much of a page one reading takes.
window.__devtool_part('design-lib/limits', [], function() {
  'use strict';

  var MAX_NODES = 15000;
  var MAX_COMPONENTS = 80;
  var MAX_FONTS = 60;
  var MAX_OWNERS = 8;
  var MAX_READING = 480 * 1024; // of one walk reading; agnt refuses one over 512 KB
  var SLICE_MS = 12; // a walk reads the page a person is using: never longer at once
  var MAX_LINKS = 1000;
  var MAX_VARS = 400;
  var MAX_EXAMPLES = 2;
  var MAX_DISCLOSURES = 5;
  var MAX_BOXES = 200;
  var SNAP_NODES = 400, SNAP_HTML = 48 * 1024, SNAP_CSS = 96 * 1024;

  return {
    MAX_NODES: MAX_NODES,
    MAX_COMPONENTS: MAX_COMPONENTS,
    MAX_FONTS: MAX_FONTS,
    MAX_OWNERS: MAX_OWNERS,
    MAX_READING: MAX_READING,
    SLICE_MS: SLICE_MS,
    MAX_LINKS: MAX_LINKS,
    MAX_VARS: MAX_VARS,
    MAX_EXAMPLES: MAX_EXAMPLES,
    MAX_DISCLOSURES: MAX_DISCLOSURES,
    MAX_BOXES: MAX_BOXES,
    SNAP_NODES: SNAP_NODES,
    SNAP_HTML: SNAP_HTML,
    SNAP_CSS: SNAP_CSS
  };
});
