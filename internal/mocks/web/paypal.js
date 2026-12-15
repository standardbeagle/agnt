// agnt's stand-in for the PayPal JavaScript SDK: Buttons with createOrder,
// onApprove, onCancel and onError, answered by the PayPal mock on this machine.
// It is not PayPal's code and does not look like PayPal's button.
(function() {
  'use strict';

  var script = document.currentScript;
  var BASE = script && /\/sdk\/js(\?|$)/.test(script.src) ? script.src.replace(/\/sdk\/js.*$/, '') : '/__devtool_mocks/paypal';

  function unsupported(what) {
    var m = 'agnt mock: ' + what + ' is not supported by the PayPal stand-in. Use PayPal\'s own sandbox for it.';
    console.error(m);
    return new Error(m);
  }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function(k) { e.setAttribute(k, attrs[k]); });
    if (text) e.textContent = text;
    return e;
  }

  // ask is the window PayPal opens: what does the customer do?
  function ask(id) {
    return new Promise(function(resolve) {
      var host = el('div', { 'data-agnt-mock': 'paypal-window' });
      var root = host.attachShadow({ mode: 'open' });
      root.appendChild(el('style', {}, 'dialog{font:16px/1.5 system-ui;border:2px dashed #b45309;border-radius:8px;padding:20px;max-width:340px;color:#111;background:#fff}button{font:inherit;padding:8px 14px;margin-right:8px}'));
      var d = el('dialog', { 'aria-label': 'agnt mock PayPal window' });
      d.appendChild(el('strong', {}, 'agnt mock: PayPal window'));
      d.appendChild(el('p', {}, 'Order ' + id + '. You are a customer agnt made up. No money moves.'));
      function end(ok) { host.remove(); resolve(ok); }
      [['Approve', true], ['Cancel', false]].forEach(function(b) {
        var btn = el('button', { type: 'button' }, b[0]);
        btn.addEventListener('click', function() { end(b[1]); });
        d.appendChild(btn);
      });
      d.addEventListener('cancel', function(e) { e.preventDefault(); end(false); });
      root.appendChild(d);
      document.body.appendChild(host);
      if (d.showModal) d.showModal(); else d.setAttribute('open', '');
    });
  }

  var serverSide = {
    order: {
      create: function() { throw unsupported('actions.order.create() (create the order on your server)'); },
      capture: function() { throw unsupported('actions.order.capture() (capture the order on your server)'); },
      authorize: function() { throw unsupported('actions.order.authorize() (authorize the order on your server)'); }
    },
    restart: function() { throw unsupported('actions.restart()'); }
  };

  function Buttons(options) {
    var o = options || {};
    ['createSubscription', 'createBillingAgreement', 'createVaultSetupToken', 'onShippingChange', 'onShippingAddressChange', 'onShippingOptionsChange'].forEach(function(k) {
      if (o[k]) throw unsupported('Buttons({ ' + k + ' })');
    });
    var host = null, enabled = true, busy = false;

    function fail(e) {
      if (o.onError) o.onError(e); else console.error('agnt mock PayPal:', e);
    }
    function click() {
      if (busy) return;
      var go = true;
      busy = true;
      Promise.resolve().then(function() {
        return o.onClick && o.onClick({ fundingSource: 'paypal' }, { resolve: function() { return true; }, reject: function() { go = false; } });
      }).then(function(r) {
        if (!go || r === false || !enabled) return;
        if (!o.createOrder) throw unsupported('Buttons() without createOrder');
        return Promise.resolve(o.createOrder({ paymentSource: 'paypal' }, serverSide)).then(function(id) {
          if (!id || typeof id !== 'string') throw new Error('Expected an order id to be passed');
          return ask(id).then(function(ok) {
            return fetch(BASE + '/checkoutnow?token=' + encodeURIComponent(id), { method: 'POST', redirect: 'manual', body: new URLSearchParams({ 'do': ok ? 'approve' : 'cancel' }) }).then(function(resp) {
              if (resp.status >= 400) throw new Error('agnt mock: the PayPal mock has no order ' + id + '. Was it created at the mock?');
              if (!ok) return o.onCancel && o.onCancel({ orderID: id }, {});
              return o.onApprove && o.onApprove({ orderID: id, payerID: 'AGNTMOCKPAYER', paymentSource: 'paypal', facilitatorAccessToken: 'agnt-mock' }, serverSide);
            });
          });
        });
      }).catch(fail).then(function() { busy = false; });
    }

    return {
      isEligible: function() { return !o.fundingSource || o.fundingSource === 'paypal'; },
      render: function(where) {
        var target = typeof where === 'string' ? document.querySelector(where) : where;
        if (!target) return Promise.reject(new Error('Document is ready and element ' + where + ' does not exist'));
        host = el('div', { 'data-agnt-mock': 'paypal-buttons' });
        var root = host.attachShadow({ mode: 'open' });
        root.appendChild(el('style', {}, 'button{font:600 16px system-ui;width:100%;padding:12px;border:2px dashed #b45309;border-radius:6px;background:#fff;color:#111;cursor:pointer}button:disabled{opacity:.5}'));
        var b = el('button', { type: 'button' }, 'Pay with PayPal (agnt mock)');
        b.addEventListener('click', click);
        root.appendChild(b);
        target.appendChild(host);
        if (o.onInit) o.onInit({}, { enable: function() { enabled = true; b.disabled = false; return Promise.resolve(); }, disable: function() { enabled = false; b.disabled = true; return Promise.resolve(); } });
        return Promise.resolve();
      },
      close: function() { if (host) host.remove(); host = null; return Promise.resolve(); }
    };
  }

  var api = {
    version: 'agnt-mock',
    FUNDING: { PAYPAL: 'paypal', CARD: 'card', VENMO: 'venmo', PAYLATER: 'paylater', CREDIT: 'credit' },
    Buttons: Buttons,
    getFundingSources: function() { return ['paypal']; },
    isFundingEligible: function(f) { return f === 'paypal'; }
  };
  ['CardFields', 'HostedFields', 'Marks', 'Messages', 'Googlepay', 'Applepay', 'PaymentFields'].forEach(function(n) {
    api[n] = function() { throw unsupported('paypal.' + n + '()'); };
  });
  window[(script && script.getAttribute('data-namespace')) || 'paypal'] = api;
})();
