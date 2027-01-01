// Small helpers the tab and the viewer are built with.
window.__devtool_part('outbox/widgets', [], function() {
  'use strict';

  var KIND_LABEL = { email: 'Email', notification: 'Notification', sms: 'SMS', push: 'Push', chat: 'Chat' };

  // ---- small DOM helpers ----------------------------------------------------

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function button(label, onClick, opts) {
    var o = opts || {};
    var b = el('button', 'agnt-btn' + (o.cls ? ' ' + o.cls : ''), label);
    b.type = 'button';
    b.setAttribute('data-variant', o.variant || 'secondary');
    b.setAttribute('data-size', 'sm');
    if (o.title) b.title = o.title;
    b.addEventListener('click', function(e) { e.stopPropagation(); onClick(e); });
    return b;
  }

  function clock(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  function titleOf(m) { return m.subject || m.preview || '(no subject)'; }

  function recipients(m) { return (m.to || []).join(', '); }

  return {
    KIND_LABEL: KIND_LABEL,
    el: el,
    button: button,
    clock: clock,
    squash: squash,
    titleOf: titleOf,
    recipients: recipients
  };
});
