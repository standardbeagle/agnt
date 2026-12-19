// Style Editor Loader
// The style editor (style-editor.js, ~21k lines) is NOT in the always-injected
// bundle: every proxied page paid for parsing it, Inspect open or not. This
// loader ships instead. It publishes window.__devtool_style_editor as a small
// stand-in that answers "not open" until the editor is needed, and loads the
// real editor from the proxy's own content-addressed asset
// (window.__devtool_style_editor_src, /__devtool/style-editor.<hash>.js) the
// first time Inspect opens: the indicator's Inspect button, Alt+Shift+I, the
// __devtool.styleEditor API, or a "Show at this width" frame session.
//
// The stand-in is the object callers keep. api.js copies its methods into the
// window.__devtool literal at bundle eval, so every stand-in method delegates
// to the real editor once it has loaded; methods only the real editor has
// (queueResize, authoredSource, ...) are added to the stand-in on load, and
// their callers already check `typeof fn === 'function'` first.
//
// A failed load is loud: a console error, an agnt toast, and the promise
// rejects. The next attempt retries.

(function() {
  'use strict';

  if (window.__devtool_style_editor) return; // a real editor or a stand-in is already here

  // Shared by the always-loaded formatter and the lazy CHANGED panel.
  function styleRuleLocation(src) {
    var where = src.selector + (src.nestedIn ? ' (nested inside ' + src.nestedIn + ')' : '') +
      (src.sheet ? ' in ' + src.sheet : '');
    [src.media, src.container, src.layer, src.supports].forEach(function(label) {
      if (label) where += ' (inside ' + label + ')';
    });
    return where;
  }

  function revertRule(ch, target) {
    var src = ch.source;
    var m = ch.sourceMap;
    if (m && m.kind === 'class-add') return { current: 'remove class ' + m.add, guidance: 'remove class ' + m.add + ' from ' + target };
    if (m && m.kind === 'class-swap' && (m.classes || []).indexOf(m.to) >= 0) {
      return { current: ch.current, guidance: 'restore class ' + m.from + ' and keep ' + m.to + ' on ' + target };
    }
    if (m && m.kind === 'class-swap') return { current: ch.current, guidance: 'swap class ' + m.to + ' → ' + m.from + ' on ' + target };
    if (ch.restorePrevious) return { current: ch.current, guidance: 'restore ' + ch.property + ': ' + ch.current + ' for ' + target };
    if (!src || (src.unreadable > 0 && !src.selector)) return { current: ch.current, guidance: '' };
    if (src.none || src.base) return { current: 'remove the added declaration', guidance: 'remove the ' + ch.property + ' declaration you added for ' + target };
    if (!src.selector) return { current: ch.current, guidance: '' };
    var where = styleRuleLocation(src);
    if (!src.value) return { current: 'remove the added declaration', guidance: 'remove the ' + ch.property + ' declaration you added in ' + where };
    return { current: ch.current, guidance: 'restore ' + (src.via || ch.property) + ': ' + src.value + (src.important ? ' !important' : '') + ' in ' + where };
  }

  window.__devtool_style_descriptions = { location: styleRuleLocation, revert: revertRule };

  var impl = null;      // the real editor's API, once loaded
  var inflight = null;  // the shared load promise
  var pendingPorts = []; // frame-session ports that arrived before the editor loaded

  function loadFailed(err) {
    var msg = 'agnt: the style editor failed to load: ' + (err && err.message ? err.message : err);
    try { console.error('[StyleEditor] ' + msg); } catch (e) { /* no console */ }
    try {
      var toast = window.__devtool_toast;
      if (toast && typeof toast.error === 'function') toast.error('Inspect could not load. Reload the page to try again.');
      else if (toast && typeof toast.show === 'function') toast.show('Inspect could not load. Reload the page to try again.', 'error');
    } catch (e) { /* toast is optional */ }
  }

  function ensure() {
    if (impl) return Promise.resolve(impl);
    if (inflight) return inflight;
    inflight = new Promise(function(resolve, reject) {
      var src = window.__devtool_style_editor_src;
      if (!src) {
        var e = new Error('no style editor asset path (window.__devtool_style_editor_src is unset)');
        inflight = null;
        loadFailed(e);
        reject(e);
        return;
      }
      var script = document.createElement('script');
      script.src = src;
      script.setAttribute('data-devtool-style-editor', '1');
      script.onload = function() {
        if (impl) { resolve(impl); return; }
        var e = new Error('loaded ' + src + ' but the editor did not register');
        inflight = null;
        loadFailed(e);
        reject(e);
      };
      script.onerror = function() {
        var e = new Error('could not load ' + src);
        inflight = null;
        try { script.remove(); } catch (x) { /* detached */ }
        loadFailed(e);
        reject(e);
      };
      (document.head || document.documentElement).appendChild(script);
    });
    return inflight;
  }

  // call runs fn on the real editor, loading it first.
  function call(name, args) {
    return ensure().then(function(api) {
      return api[name].apply(api, args);
    });
  }

  var stub = {
    __lazyStub: true,
    ensure: ensure,
    isLoaded: function() { return !!impl; },
    open: function() { if (impl) return impl.open.apply(impl, arguments); var a = arguments; call('open', a).catch(function() {}); },
    toggle: function() { if (impl) return impl.toggle.apply(impl, arguments); var a = arguments; call('toggle', a).catch(function() {}); },
    startSelection: function() { if (impl) return impl.startSelection.apply(impl, arguments); var a = arguments; call('startSelection', a).catch(function() {}); },
    showAtThisWidth: function() { if (impl) return impl.showAtThisWidth.apply(impl, arguments); var a = arguments; return call('showAtThisWidth', a); },
    close: function() { if (impl) return impl.close.apply(impl, arguments); },
    isOpen: function() { return impl ? impl.isOpen() : false; },
    getState: function() {
      if (impl) return impl.getState();
      return { isOpen: false, selecting: false, pinned: false, hasSelection: false, selectionCount: 0,
        selector: null, xpath: null, beforeScreenshotId: null, changesCount: 0, loaded: false };
    },
    getChanges: function() { return impl ? impl.getChanges.apply(impl, arguments) : []; },
    getRuleEdits: function() { return impl ? impl.getRuleEdits.apply(impl, arguments) : []; },
    getSelection: function() { return impl ? impl.getSelection.apply(impl, arguments) : []; },
    attachChanges: function() { return impl ? impl.attachChanges.apply(impl, arguments) : null; }
  };

  // register is called by style-editor.js when it loads: it hands over the real
  // API. Stand-in methods delegate from now on; methods only the real editor
  // has are added to the stand-in so existing references see them.
  stub.__register = function(api) {
    impl = api;
    for (var k in api) {
      if (Object.prototype.hasOwnProperty.call(api, k) && !Object.prototype.hasOwnProperty.call(stub, k)) {
        stub[k] = api[k];
      }
    }
    // Ports that arrived while loading go to the real editor in order.
    var ports = pendingPorts;
    pendingPorts = [];
    for (var i = 0; i < ports.length; i++) {
      try { api._frameSync.acceptPort(ports[i].port, ports[i].data); } catch (e) { loadFailed(e); }
    }
  };

  window.__devtool_style_editor = stub;

  // Alt+Shift+I opens Inspect before the editor has loaded. Once it has, the
  // editor's own key handler takes over and this one stands aside.
  window.addEventListener('keydown', function(e) {
    if (impl) return;
    if (!(e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyI')) return;
    var t = e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'textarea' || tag === 'input' || (t && t.isContentEditable)) return;
    e.preventDefault();
    e.stopPropagation();
    call('toggle', []).catch(function() {});
  }, true);

  // "Show at this width": the main window hands this frame a MessagePort. If
  // the editor is not loaded yet, keep the port, load, then hand it over.
  window.addEventListener('message', function(e) {
    if (impl) return; // the real editor's own listener handles it
    if (!e || e.origin !== window.location.origin) return;
    if (!e.data || e.data.__devtool_inspect_channel !== true) return;
    if (!e.ports || !e.ports[0]) return;
    pendingPorts.push({ port: e.ports[0], data: e.data });
    ensure().catch(function() {});
  });
})();
