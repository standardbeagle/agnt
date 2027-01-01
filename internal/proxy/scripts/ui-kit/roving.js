// Arrow keys inside a toolbar.
window.__devtool_part('ui-kit/roving', [], function() {
  'use strict';

  // Roving focus for a toolbar: one Tab stop, arrow keys move within it.
  function roving(bar) {
    bar.setAttribute('role', 'toolbar');
    function buttons() {
      return Array.prototype.filter.call(bar.querySelectorAll('button'), function(b) {
        return !b.disabled && !b.closest('[hidden]');
      });
    }
    function sync(active) {
      var list = buttons();
      var current = active || list.filter(function(b) { return b.tabIndex === 0; })[0] || list[0];
      list.forEach(function(b) { b.tabIndex = b === current ? 0 : -1; });
    }
    bar.addEventListener('focusin', function(e) {
      if (e.target && e.target.tagName === 'BUTTON') sync(e.target);
    });
    bar.addEventListener('keydown', function(e) {
      var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 'first', End: 'last' };
      var k = keys[e.key];
      if (!k) return;
      var list = buttons();
      var i = list.indexOf(e.target);
      if (i === -1) return;
      e.preventDefault();
      var next = k === 'first' ? list[0] : k === 'last' ? list[list.length - 1] : list[(i + k + list.length) % list.length];
      sync(next);
      next.focus();
    });
    return { sync: sync };
  }

  return {
    roving: roving
  };
});
