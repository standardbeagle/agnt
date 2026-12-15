// Kestrel shop: the bag counter.
(function () {
  var start = function () {
    var n = 0, bag = document.getElementById('bag');
    document.querySelectorAll('button').forEach(function (b) { b.addEventListener('click', function () { bag.textContent = ++n; }); });
    document.documentElement.dataset.shop = 'ready';
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
