// Small helpers the cards and the HUD are built with, and where both are mounted.
window.__devtool_part('agent-loop/widgets', [
  'agent-loop/shared', 'agent-loop/styles'
], function(
  shared, styles
) {
  'use strict';

  var T = window.__devtoolTokens;
  var kit = window.__devtoolKit;

  // ------------------------------------------------------------- helpers

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function rel(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 5) return 'now';
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    return Math.floor(m / 60) + 'h';
  }

  function span(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    return m + 'm ' + (s % 60 < 10 ? '0' : '') + (s % 60) + 's';
  }

  function clock(ts) {
    var d = new Date(ts);
    var p = function(n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function motionOn() {
    var m = T.motion ? T.motion() : null;
    return !(m && m.reduce);
  }

  function mount() {
    if (shared.mountRoot) return shared.mountRoot;
    shared.mountRoot = (typeof window.__devtoolGetMountRoot === 'function' && window.__devtoolGetMountRoot()) || document.documentElement;
    kit.adopt(shared.mountRoot.nodeType === 11 ? shared.mountRoot : document);
    var style = document.createElement('style');
    style.id = '__devtool-agentloop-style';
    style.textContent = styles.css();
    shared.mountRoot.appendChild(style);
    return shared.mountRoot;
  }

  function byId(id) {
    var root = mount();
    return root.getElementById ? root.getElementById(id) : root.querySelector('#' + id);
  }

  return {
    el: el,
    plural: plural,
    rel: rel,
    span: span,
    clock: clock,
    motionOn: motionOn,
    mount: mount,
    byId: byId
  };
});
