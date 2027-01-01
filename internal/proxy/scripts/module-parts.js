// How the files of a large module become one module.
//
// Each file defines one part: its name, the parts it takes, and a function
// that is handed their interfaces, in that order, and returns its own. What a
// part does not return stays private to its file.
//
//   window.__devtool_part('board/theme', ['board/model'], function(model) {
//     return { tokenVars: tokenVars };
//   });
//
// module_parts.go lists a module's files. They are joined into one script, and
// the last of them, the module's own file, calls __devtool_part.start(). The
// parts defined since the last start are then built in that order. An interface
// is one object from the beginning, so two parts can take each other; its
// members are there once its part is built. While a part is being built it can
// use only parts listed before it. Afterwards, in handlers and functions, it can
// use all it takes.
//
// A module that is not always wanted gives start a function that says so: when
// it does not return true, nothing is built.
(function() {
  'use strict';

  var parts = [];

  function definePart(name, takes, build) {
    parts.push({ name: name, takes: takes, build: build });
  }

  definePart.start = function(wanted) {
    var defined = parts;
    parts = [];
    if (wanted && wanted() !== true) return;

    var interfaces = Object.create(null);
    defined.forEach(function(part) {
      if (interfaces[part.name]) throw new Error('Part defined twice: ' + part.name);
      interfaces[part.name] = {};
    });
    defined.forEach(function(part) {
      var taken = part.takes.map(function(name) {
        if (!interfaces[name]) throw new Error('Part ' + part.name + ' takes unknown part ' + name);
        return interfaces[name];
      });
      Object.assign(interfaces[part.name], part.build.apply(null, taken));
    });
  };

  window.__devtool_part = definePart;
})();
