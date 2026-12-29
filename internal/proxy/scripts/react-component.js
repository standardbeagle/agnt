// react-component.js: the React component that drew an element, from the fiber
// React keeps on it. In every bundle, so that whoever names components (the
// style editor, which loads on demand, and the design library) asks one place.
(function() {
  'use strict';

  // Find the React fiber key on an element.
  // React attaches internal data using a property like
  // __reactFiber$xxxx (React 18+) or __reactInternalInstance$xxxx (React 16-17).
  // Returns the key string or null.
  function findFiberKey(el) {
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0 ||
          keys[i].indexOf('__reactInternalInstance$') === 0) {
        return keys[i];
      }
    }
    return null;
  }

  // Unwrap React.memo / React.forwardRef wrappers to get the actual component type.
  // These wrappers nest the real component under .type or .render.
  function unwrapType(fiberType) {
    if (!fiberType) return fiberType;
    // React.memo wraps in { $$typeof: Symbol(react.memo), type: inner }
    if (fiberType.$$typeof && fiberType.type) return unwrapType(fiberType.type);
    // React.forwardRef wraps in { $$typeof: Symbol(react.forward_ref), render: fn }
    if (fiberType.$$typeof && fiberType.render) return fiberType.render;
    return fiberType;
  }

  // Extract a human-readable component name from a fiber node.
  function getComponentName(fiber) {
    if (!fiber || !fiber.type) return null;
    var t = unwrapType(fiber.type);
    if (typeof t === 'string') return null; // native DOM element like 'div'
    if (typeof t === 'function') return t.displayName || t.name || null;
    if (typeof t === 'object' && t !== null) return t.displayName || t.name || null;
    return null;
  }

  // servedFile is the source file behind a stack frame's address, '' when the
  // address names a bundle or a library. A development server serves each source
  // file under its own name (Vite) or evaluates it under one (webpack); a plain
  // .js address can just as well be a bundle, so it is not taken for a source.
  function servedFile(url) {
    if (url.indexOf('/node_modules/') !== -1) return '';
    var own = /^webpack-internal:\/\/\/(?:\([^)]*\)\/)?(?:\.\/)?([^?#]+)/.exec(url);
    if (own) return own[1];
    var path;
    try {
      var u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) return '';
      path = decodeURIComponent(u.pathname);
    } catch (e) { return ''; }
    if (!/\.(?:jsx|tsx|ts|mts)$/i.test(path)) return '';
    return path.indexOf('/@fs/') === 0 ? path.slice(4) : path.slice(1);
  }

  // fileInStack finds the frame of the function called fnName, as Chrome
  // ("at Name (url:1:2)") and as Firefox and Safari ("Name@url:1:2") write it.
  function fileInStack(stack, fnName) {
    var lines = String((stack && stack.stack) || stack || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var m = /^\s*at (?:new )?(\S+)(?: \[as [^\]]+\])? \((.+):\d+:\d+\)$/.exec(lines[i]) || /^([^@\s]+)@(.+):\d+:\d+$/.exec(lines[i]);
      if (m && (m[1] === fnName || m[1] === fnName + '.render')) return servedFile(m[2]);
    }
    return '';
  }

  // sourceOf is the file component is defined in, read from the nearest element
  // above fiber that the component itself wrote: React's development build says
  // where each element was written, up to version 18 as a file and line, since
  // 19 as a stack. The stack's line counts the served code, so it is left out.
  // component's own mark is where it is used, not where it is defined.
  var sources = typeof WeakMap === 'function' ? new WeakMap() : null; // by component type
  function sourceOf(fiber, component) {
    if (sources && sources.has(component.type)) return sources.get(component.type);
    for (var f = fiber; f && f !== component; f = f.return) {
      if (!f._debugOwner || f._debugOwner.type !== component.type) continue;
      var source = null;
      if (f._debugSource) {
        source = { fileName: f._debugSource.fileName || null, lineNumber: f._debugSource.lineNumber || null };
      } else if (f._debugStack) {
        var file = fileInStack(f._debugStack, unwrapType(component.type).name);
        if (file) source = { fileName: file, lineNumber: null };
      }
      if (sources) sources.set(component.type, source);
      return source;
    }
    return null;
  }

  // Detect the React component associated with a DOM element.
  // Walks up the DOM tree to find the nearest fiber, then walks up the fiber
  // tree to find the nearest component boundary (non-host fiber).
  // Returns null if no React detected, or {componentName, props, source, hasState};
  // source is the component's file, null when React does not say.
  function detectReactComponent(element) {
    if (!element || !element.nodeType) return null;

    // Walk up DOM to find an element that has a fiber key
    var fiberKey = null;
    var el = element;
    while (el && el.nodeType === 1) {
      fiberKey = findFiberKey(el);
      if (fiberKey) break;
      el = el.parentElement;
    }
    if (!fiberKey) return null;

    // Get the fiber node from the DOM element
    var fiber = el[fiberKey];
    if (!fiber) return null;

    // Walk up the fiber tree to find the nearest component boundary.
    // Host fibers (tag 5 = HostComponent, tag 6 = HostText) represent DOM nodes;
    // we want the first ancestor whose type is a function or object (a React component).
    var current = fiber;
    while (current) {
      var name = getComponentName(current);
      if (name) {
        return {
          componentName: name,
          props: current.memoizedProps || {},
          source: sourceOf(fiber, current),
          hasState: current.memoizedState !== null && current.memoizedState !== undefined
        };
      }
      current = current.return;
    }

    return null;
  }

  window.__devtool_react_component = { detect: detectReactComponent };
})();
