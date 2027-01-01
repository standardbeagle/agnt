// The style editor's own set of parts (module-parts.js says what a part is).
//
// style-editor.js, the last file, calls start().
(function() {
  'use strict';

  var definePart = window.__devtool_part.newPartDefiner();
  var build = definePart.start;

  definePart.start = function() {
    delete window.__devtool_style_editor_part;

    // Loaded a second time behind the lazy stand-in: keep the first.
    var existing = window.__devtool_style_editor;
    if (existing && existing.__lazyStub && existing.isLoaded && existing.isLoaded()) return;

    build();
  };

  window.__devtool_style_editor_part = definePart;
})();
