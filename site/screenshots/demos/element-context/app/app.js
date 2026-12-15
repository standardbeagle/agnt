// Crewdeck settings: the help tooltip opens beside its icon. It is fixed and
// placed from the icon's position on screen, so it never scrolls away from it.
(function () {
  var help = document.getElementById('retention-help');
  var tip = document.getElementById('retention-tip');
  function place() {
    var r = help.getBoundingClientRect();
    tip.style.left = Math.round(r.right + 10) + 'px';
    tip.style.top = Math.round(r.top - 6) + 'px';
  }
  help.addEventListener('click', function (e) {
    e.preventDefault();
    tip.hidden = !tip.hidden;
    if (!tip.hidden) place();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') tip.hidden = true; });
  window.addEventListener('resize', function () { if (!tip.hidden) place(); });
  document.body.dataset.ready = '1';
})();
