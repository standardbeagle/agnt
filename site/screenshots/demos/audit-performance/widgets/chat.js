// "Third-party" chat bubble.
(function () {
  var add = function () {
    var b = document.createElement('div'); b.id = 'chat'; b.textContent = 'Ask a mechanic';
    document.body.appendChild(b);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();
