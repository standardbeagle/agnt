// "Third-party" review stars.
(function () {
  var add = function () {
    document.querySelectorAll('[data-stars]').forEach(function (e) { e.textContent = '★★★★★ ' + e.dataset.stars; });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();
