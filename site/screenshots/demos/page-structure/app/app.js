// Harborline Ops: the Region filter menu and the saved toast. Synthetic data.
(function () {
  var btn = document.getElementById('region-btn');
  var menu = document.getElementById('region-menu');
  var label = document.getElementById('region-label');
  function open(on) {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
  }
  btn.addEventListener('click', function (e) { e.stopPropagation(); open(menu.hidden); });
  menu.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-region]');
    if (!b) return;
    btn.textContent = 'Region: ' + b.dataset.region + ' ▾';
    label.textContent = b.dataset.region;
    open(false);
  });
  document.addEventListener('click', function () { open(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') open(false); });
  document.body.dataset.ready = '1';
})();
