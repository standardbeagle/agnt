// agnt's stand-in for Stripe.js: the documented calls a card checkout uses,
// answered by the Stripe mock on this machine. It is not Stripe's code and it
// does not look like Stripe's fields. Anything it does not do throws and says so.
(function() {
  'use strict';

  var own = document.currentScript && document.currentScript.src;
  var BASE = own && /\/stripe\.js(\?|$)/.test(own) ? own.replace(/\/stripe\.js.*$/, '') : '/__devtool_mocks/stripe';

  function unsupported(what) {
    var m = 'agnt mock: ' + what + ' is not supported by the Stripe.js stand-in. Use Stripe\'s own test mode for it.';
    console.error(m);
    return new Error(m);
  }
  function refuse(what) { return function() { throw unsupported(what); }; }

  function call(method, path, key, params) {
    var body = new URLSearchParams();
    body.append('key', key);
    (function add(prefix, v) {
      if (v === undefined || v === null) return;
      if (typeof v === 'object') Object.keys(v).forEach(function(k) { add(prefix ? prefix + '[' + k + ']' : k, v[k]); });
      else body.append(prefix, String(v));
    })('', params || {});
    var opts = { method: method, credentials: 'omit' };
    if (method === 'GET') path += '?' + body.toString();
    else opts.body = body;
    return fetch(BASE + path, opts).then(function(r) {
      return r.text().then(function(t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) { /* a refusal in plain text */ }
        if (r.ok && j) return { value: j };
        return { error: (j && j.error) || { type: 'api_error', message: t || 'The mock answered ' + r.status } };
      });
    }, function() { return { error: { type: 'api_connection_error', message: 'The Stripe mock could not be reached.' } }; });
  }

  function intentOf(secret) {
    var id = String(secret || '').split('_secret_')[0];
    if (!/^pi_/.test(id)) throw new Error('agnt mock: "' + String(secret) + '" is not a PaymentIntent client secret');
    return id;
  }

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function(k) { e.setAttribute(k, attrs[k]); });
    if (text) e.textContent = text;
    return e;
  }

  // bank asks what the customer does on the 3-D Secure page.
  function bank() {
    return new Promise(function(resolve) {
      var host = el('div', { 'data-agnt-mock': 'stripe-3ds' });
      var root = host.attachShadow({ mode: 'open' });
      root.appendChild(el('style', {}, 'dialog{font:16px/1.5 system-ui;border:2px dashed #b45309;border-radius:8px;padding:20px;max-width:340px;color:#111;background:#fff}button{font:inherit;padding:8px 14px;margin-right:8px}'));
      var d = el('dialog', { 'aria-label': 'agnt mock 3-D Secure' });
      d.appendChild(el('strong', {}, 'agnt mock: 3-D Secure'));
      d.appendChild(el('p', {}, 'The bank asks the customer to approve this payment. No money moves.'));
      function end(ok) { host.remove(); resolve(ok); }
      [['Approve', true], ['Fail authentication', false]].forEach(function(b) {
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

  var FIELDS = { card: 1, payment: 1, cardNumber: 1, cardExpiry: 1, cardCvc: 1 };

  function createElement(type, options, elements) {
    if (!FIELDS[type]) throw unsupported('the "' + type + '" element');
    var handlers = {};
    var values = { number: '', exp: '', cvc: '' };
    var host = null;
    var self = { _type: type, _values: values };

    function emit(name, data) { (handlers[name] || []).slice().forEach(function(f) { f(Object.assign({ elementType: type }, data)); }); }
    var want = type === 'cardNumber' ? ['number'] : type === 'cardExpiry' ? ['exp'] : type === 'cardCvc' ? ['cvc'] : ['number', 'exp', 'cvc'];
    function done(k) {
      var v = values[k].replace(/\D/g, '');
      return k === 'number' ? v.length >= 13 : k === 'exp' ? v.length === 4 : v.length >= 3;
    }
    self._complete = function() { return want.every(done); };
    self._problem = function() {
      var bad = want.filter(function(k) { return !done(k); })[0];
      return bad && { type: 'validation_error', code: 'incomplete_' + { number: 'number', exp: 'expiry', cvc: 'cvc' }[bad],
        message: { number: 'Your card number is incomplete.', exp: 'Your card’s expiration date is incomplete.', cvc: 'Your card’s security code is incomplete.' }[bad] };
    };

    self.mount = function(where) {
      var target = typeof where === 'string' ? document.querySelector(where) : where;
      if (!target) throw new Error('The selector you specified (' + where + ') applies to no DOM elements that are currently on the page.');
      self.unmount();
      host = el('div', { 'data-agnt-mock': 'stripe-' + type });
      var root = host.attachShadow({ mode: 'open' });
      root.appendChild(el('style', {}, ':host{display:block}div{font:16px/1.4 system-ui;border:2px dashed #b45309;border-radius:6px;padding:8px;background:#fff;color:#111}small{display:block;color:#92400e}input{font:inherit;width:100%;box-sizing:border-box;margin-top:4px;padding:6px}'));
      var box = el('div', {});
      if (want.length > 1 || type === 'cardNumber') box.appendChild(el('small', {}, 'agnt mock — Stripe’s published test cards only'));
      want.forEach(function(k) {
        var f = el('input', { name: k, inputmode: 'numeric', autocomplete: 'off', 'aria-label': { number: 'Card number', exp: 'Expiry, MM / YY', cvc: 'Security code' }[k],
          placeholder: { number: '4242 4242 4242 4242', exp: 'MM / YY', cvc: 'CVC' }[k] });
        f.value = values[k];
        f.addEventListener('input', function() {
          values[k] = f.value;
          var empty = want.every(function(w) { return !values[w]; });
          emit('change', { complete: self._complete(), empty: empty, collapsed: false, error: undefined, brand: /^4/.test(values.number) ? 'visa' : 'unknown', value: { type: 'card' } });
        });
        f.addEventListener('focus', function() { emit('focus'); });
        f.addEventListener('blur', function() { emit('blur'); });
        box.appendChild(f);
      });
      root.appendChild(box);
      target.textContent = '';
      target.classList.add('StripeElement');
      target.appendChild(host);
      setTimeout(function() { emit('ready', { element: self }); }, 0);
    };
    self.unmount = function() { if (host) { if (host.parentNode) host.parentNode.classList.remove('StripeElement'); host.remove(); host = null; } };
    self.destroy = function() { self.unmount(); elements._drop(self); };
    self.update = function() {};
    self.collapse = function() {};
    self.focus = function() { if (host) host.shadowRoot.querySelector('input').focus(); };
    self.blur = function() { if (host && host.shadowRoot.activeElement) host.shadowRoot.activeElement.blur(); };
    self.clear = function() { values.number = values.exp = values.cvc = ''; if (host) host.shadowRoot.querySelectorAll('input').forEach(function(i) { i.value = ''; }); };
    self.on = function(n, f) { (handlers[n] = handlers[n] || []).push(f); return self; };
    self.once = function(n, f) { return self.on(n, function g(e) { self.off(n, g); f(e); }); };
    self.off = function(n, f) { handlers[n] = f ? (handlers[n] || []).filter(function(g) { return g !== f; }) : []; return self; };
    return self;
  }

  function createElements(options) {
    var made = [];
    var group = {
      _options: Object.assign({}, options),
      _drop: function(e) { made = made.filter(function(x) { return x !== e; }); },
      create: function(type, o) { var e = createElement(type, o, group); made.push(e); return e; },
      getElement: function(type) { var t = typeof type === 'string' ? type : type && type.__elementType; return made.filter(function(e) { return e._type === t; })[0] || null; },
      update: function(o) { Object.assign(group._options, o); },
      fetchUpdates: function() { return Promise.resolve({}); },
      submit: function() {
        var bad = made.map(function(e) { return e._problem(); }).filter(Boolean)[0];
        return Promise.resolve(bad ? { error: bad } : { selectedPaymentMethod: 'card' });
      },
      _card: function() {
        var v = { number: '', exp: '', cvc: '' };
        made.forEach(function(e) { Object.keys(v).forEach(function(k) { if (e._values[k]) v[k] = e._values[k]; }); });
        var d = v.exp.replace(/\D/g, '');
        return { number: v.number.replace(/\s/g, ''), exp_month: d.slice(0, 2), exp_year: d.slice(2), cvc: v.cvc };
      }
    };
    return group;
  }

  window.Stripe = function Stripe(key) {
    if (!/^pk_test_/.test(String(key || ''))) {
      throw new Error(/^(pk|sk|rk)_live_/.test(String(key)) ? 'agnt mock: this is a live key. The mocks never accept live keys. Use any key that starts with pk_test_.'
        : 'agnt mock: pass a publishable test key. Any key that starts with pk_test_ works.');
    }
    var groups = [];

    function newMethod(data) {
      return call('POST', '/v1/payment_methods', key, data).then(function(r) { return r.error ? { error: r.error } : { paymentMethod: r.value }; });
    }
    function cardOf(card) {
      if (card && card.token) return { token: card.token };
      var g = groups.filter(function(x) { return card && x.getElement(card._type) === card; })[0];
      if (!g) throw unsupported('a card that is not an Element or a token');
      return g._card();
    }
    function retrieve(secret) {
      return call('GET', '/v1/payment_intents/' + intentOf(secret), key, { client_secret: secret }).then(function(r) { return r.error ? { error: r.error } : { paymentIntent: r.value }; });
    }
    function authenticate(secret) {
      return bank().then(function(ok) {
        return fetch(BASE + '/3ds/' + intentOf(secret), { method: 'POST', redirect: 'manual', body: new URLSearchParams({ 'do': ok ? 'approve' : 'fail' }) });
      }).then(function() { return retrieve(secret); }).then(function(r) {
        if (r.paymentIntent && r.paymentIntent.status === 'requires_payment_method') return { error: Object.assign({ payment_intent: r.paymentIntent }, r.paymentIntent.last_payment_error) };
        return r;
      });
    }
    function confirm(secret, params, handle) {
      return call('POST', '/v1/payment_intents/' + intentOf(secret) + '/confirm', key, Object.assign({ client_secret: secret }, params)).then(function(r) {
        if (r.error) return { error: r.error };
        if (r.value.status === 'requires_action' && handle) return authenticate(secret);
        return { paymentIntent: r.value };
      });
    }

    var stripe = {
      elements: function(o) { var g = createElements(o); groups.push(g); return g; },
      createPaymentMethod: function(a, b, c) {
        if (a && a.elements) return newMethod(Object.assign({ type: 'card', card: a.elements._card() }, a.params));
        var data = typeof a === 'string' ? Object.assign({ type: a, card: b }, c) : a || {};
        return newMethod(Object.assign({}, data, data.card ? { card: cardOf(data.card) } : {}));
      },
      confirmCardPayment: function(secret, data, options) {
        var d = data || {}, pm = d.payment_method;
        var go = function(id) {
          return confirm(secret, { payment_method: id, return_url: d.return_url, receipt_email: d.receipt_email, shipping: d.shipping, setup_future_usage: d.setup_future_usage, use_stripe_sdk: true }, !options || options.handleActions !== false);
        };
        if (!pm || typeof pm === 'string') return go(pm);
        return newMethod({ type: 'card', card: cardOf(pm.card), billing_details: pm.billing_details }).then(function(r) { return r.error ? r : go(r.paymentMethod.id); });
      },
      confirmPayment: function(o) {
        var p = o.confirmParams || {}, group = o.elements;
        var secret = o.clientSecret || (group && group._options.clientSecret);
        var ifRequired = o.redirect === 'if_required';
        if (!secret) throw new Error('agnt mock: confirmPayment needs a clientSecret, given here or to elements()');
        if (!ifRequired && !p.return_url) throw new Error('stripe.confirmPayment(): the `confirmParams.return_url` argument is required when `redirect` is not "if_required".');
        var ready = p.payment_method ? Promise.resolve({ paymentMethod: { id: p.payment_method } })
          : group.submit().then(function(r) {
            if (r.error) return r;
            return newMethod({ type: 'card', card: group._card(), billing_details: p.payment_method_data && p.payment_method_data.billing_details });
          });
        return ready.then(function(m) {
          if (m.error) return m;
          return confirm(secret, { payment_method: m.paymentMethod.id, return_url: p.return_url, receipt_email: p.receipt_email, shipping: p.shipping, use_stripe_sdk: true }, true);
        }).then(function(r) {
          if (r.error || ifRequired) return r;
          var u = new URL(p.return_url, location.href);
          u.searchParams.set('payment_intent', r.paymentIntent.id);
          u.searchParams.set('payment_intent_client_secret', secret);
          u.searchParams.set('redirect_status', 'succeeded');
          (stripe._go || function(to) { location.assign(to); })(u.href);
          return new Promise(function() {}); // the page is leaving
        });
      },
      retrievePaymentIntent: retrieve,
      handleNextAction: function(o) { return authenticate(o.clientSecret); },
      handleCardAction: function(secret) { return authenticate(secret); },
      registerAppInfo: function() {}
    };
    ['createToken', 'createSource', 'retrieveSource', 'confirmSetup', 'confirmCardSetup', 'retrieveSetupIntent', 'createConfirmationToken', 'paymentRequest', 'initCheckout',
      'initEmbeddedCheckout', 'createEmbeddedCheckoutPage', 'redirectToCheckout', 'verifyIdentity', 'collectBankAccountToken', 'collectBankAccountForPayment',
      'confirmSepaDebitPayment', 'confirmIdealPayment', 'confirmKlarnaPayment', 'confirmUsBankAccountPayment', 'confirmPayPalPayment']
      .forEach(function(n) { stripe[n] = refuse('stripe.' + n + '()'); });
    return stripe;
  };
  window.Stripe.version = 'agnt-mock';
})();
