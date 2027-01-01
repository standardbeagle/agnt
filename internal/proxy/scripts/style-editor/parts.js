// The style editor's parts (module-parts.js says what a part is).
//
// style-editor.js, the last file, calls start().
(function() {
  'use strict';

  function definePart(name, takes, build) {
    window.__devtool_part(name, takes, build);
  }

  definePart.start = function() {
    delete window.__devtool_style_editor_part;

    window.__devtool_part.start(function() {
      // Loaded a second time behind the lazy stand-in: keep the first.
      var existing = window.__devtool_style_editor;
      return !(existing && existing.__lazyStub && existing.isLoaded && existing.isLoaded());
    });
  };

  window.__devtool_style_editor_part = definePart;
})();
