// Style editor parts: how the files in this folder become one editor.
//
// Each file defines one part: its name, the parts it takes, and a function
// that is handed their interfaces, in that order, and returns its own. What a
// part does not return stays private to its file.
//
// embed.go (styleEditorParts) lists the files. They are joined into the single
// script the page loads, and style-editor.js, the last of them, calls start().
// Parts are then built in that order. An interface is one object from the
// beginning, so two parts can take each other; its members are there once its
// part is built. While a part is being built it can use only parts listed
// before it. Afterwards, in handlers and functions, it can use all it takes.
(function() {
  'use strict';

  var parts = [];

  function definePart(name, takes, build) {
    parts.push({ name: name, takes: takes, build: build });
  }

  definePart.start = function() {
    delete window.__devtool_style_editor_part;

    // Loaded a second time behind the lazy stand-in: keep the first.
    var existing = window.__devtool_style_editor;
    if (existing && existing.__lazyStub && existing.isLoaded && existing.isLoaded()) return;

    var interfaces = Object.create(null);
    parts.forEach(function(part) {
      if (interfaces[part.name]) throw new Error('Style editor part defined twice: ' + part.name);
      interfaces[part.name] = {};
    });
    parts.forEach(function(part) {
      var taken = part.takes.map(function(name) {
        if (!interfaces[name]) throw new Error('Style editor part ' + part.name + ' takes unknown part ' + name);
        return interfaces[name];
      });
      Object.assign(interfaces[part.name], part.build.apply(null, taken));
    });
  };

  window.__devtool_style_editor_part = definePart;
})();
