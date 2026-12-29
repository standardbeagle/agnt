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

  // Detect the React component associated with a DOM element.
  // Walks up the DOM tree to find the nearest fiber, then walks up the fiber
  // tree to find the nearest component boundary (non-host fiber).
  // Returns null if no React detected, or {componentName, props, source, hasState}.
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
        var source = null;
        if (current._debugSource) {
          source = {
            fileName: current._debugSource.fileName || null,
            lineNumber: current._debugSource.lineNumber || null
          };
        }
        return {
          componentName: name,
          props: current.memoizedProps || {},
          source: source,
          hasState: current.memoizedState !== null && current.memoizedState !== undefined
        };
      }
      current = current.return;
    }

    return null;
  }

  window.__devtool_react_component = { detect: detectReactComponent };
})();
