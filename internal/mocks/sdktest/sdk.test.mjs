// The providers' own client libraries, pointed at the mocks. sdk_test.go
// starts the mocks and runs this with their addresses in MOCKS.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const env = JSON.parse(process.env.MOCKS);
const hooks = JSON.parse(process.env.HOOKS || '{}');
const at = (name) => new URL(env[`AGNT_MOCK_${name}_URL`]);

const Stripe = require('stripe');
const stripe = new Stripe('sk_test_sdk', { host: at('STRIPE').hostname, port: Number(at('STRIPE').port), protocol: 'http', maxNetworkRetries: 0 });

test('stripe-node: payment intents, errors, idempotency, pages of a list', async () => {
  const pi = await stripe.paymentIntents.create({ amount: 2000, currency: 'usd', payment_method: 'pm_card_visa', confirm: true, automatic_payment_methods: { enabled: true, allow_redirects: 'never' }, expand: ['latest_charge'] });
  assert.equal(pi.status, 'succeeded');
  assert.equal(pi.latest_charge.paid, true);
  await assert.rejects(stripe.paymentIntents.create({ amount: 2000, currency: 'usd', payment_method: 'pm_card_visa_chargeDeclined', confirm: true, automatic_payment_methods: { enabled: true, allow_redirects: 'never' } }), (e) => {
    assert.equal(e.type, 'StripeCardError');
    assert.equal(e.code, 'card_declined');
    return true;
  });
  const opts = { idempotencyKey: 'sdk-1' };
  const a = await stripe.customers.create({ email: 'a@example.com' }, opts);
  const b = await stripe.customers.create({ email: 'a@example.com' }, opts);
  assert.equal(a.id, b.id);
  await assert.rejects(stripe.customers.create({ email: 'b@example.com' }, opts), { type: 'StripeIdempotencyError' });
  for (let i = 0; i < 3; i++) await stripe.products.create({ name: `P${i}` });
  const names = [];
  for await (const p of stripe.products.list({ limit: 2 })) names.push(p.name);
  assert.equal(names.length, 3);
  await assert.rejects(stripe.tax.calculations.create({ currency: 'usd', line_items: [{ amount: 1, reference: 'x' }] }), /not supported by the Stripe mock/);
});

test('stripe-node: checkout, subscriptions, refunds', async () => {
  const cs = await stripe.checkout.sessions.create({ mode: 'payment', success_url: 'http://localhost/ok', line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 500, product_data: { name: 'Mug' } } }] });
  assert.match(cs.url, /^http:\/\/127\.0\.0\.1/);
  const price = await stripe.prices.create({ currency: 'usd', unit_amount: 900, recurring: { interval: 'month' }, product_data: { name: 'Plan' } });
  const cus = await stripe.customers.create({ payment_method: 'pm_card_visa' });
  const [pm] = (await stripe.paymentMethods.list({ customer: cus.id, type: 'card' })).data;
  const sub = await stripe.subscriptions.create({ customer: cus.id, items: [{ price: price.id }], default_payment_method: pm.id });
  assert.equal(sub.status, 'active');
  const pi = await stripe.paymentIntents.create({ amount: 1000, currency: 'usd', payment_method: 'pm_card_visa', confirm: true, automatic_payment_methods: { enabled: true, allow_redirects: 'never' } });
  assert.equal((await stripe.refunds.create({ payment_intent: pi.id, amount: 400 })).amount, 400);
});

test('stripe-node checks the webhook signature', () => {
  const h = hooks.stripe;
  const ev = stripe.webhooks.constructEvent(h.body, h.headers['Stripe-Signature'], env.STRIPE_WEBHOOK_SECRET);
  assert.equal(ev.object, 'event');
  assert.throws(() => stripe.webhooks.constructEvent(h.body + ' ', h.headers['Stripe-Signature'], env.STRIPE_WEBHOOK_SECRET));
});

test('resend', async () => {
  const { Resend } = require('resend');
  const r = new Resend('re_sdk', { baseUrl: env.AGNT_MOCK_RESEND_URL });
  const ok = await r.emails.send({ from: 'A <a@example.com>', to: 'b@example.com', subject: 'Hi', html: '<p>x</p>' });
  assert.ok(ok.data.id, JSON.stringify(ok.error));
  const bad = await r.emails.send({ from: 'a@example.com', subject: 'Hi', html: '<p>x</p>' });
  assert.ok(bad.error && bad.error.message);
});

test('sendgrid', async () => {
  const mail = require('@sendgrid/mail');
  mail.setApiKey('SG.sdk');
  mail.client.setDefaultRequest('baseUrl', env.AGNT_MOCK_SENDGRID_URL);
  const [res] = await mail.send({ from: 'a@example.com', to: 'b@example.com', subject: 'Hi', text: 'x' });
  assert.equal(res.statusCode, 202);
  await assert.rejects(mail.send({ from: 'a@example.com', to: ['b@example.com', 'b@example.com'], subject: 'Hi', text: 'x' }), (e) => e.code === 400 && Array.isArray(e.response.body.errors));
});

test('postmark', async () => {
  const { ServerClient } = require('postmark');
  const c = new ServerClient('POSTMARK_API_TEST', { useHttps: false, requestHost: at('POSTMARK').host });
  const r = await c.sendEmail({ From: 'a@example.com', To: 'b@example.com', Subject: 'Hi', TextBody: 'x' });
  assert.equal(r.ErrorCode, 0);
  await assert.rejects(c.sendEmail({ From: 'a@example.com', To: '', Subject: 'Hi', TextBody: 'x' }), (e) => e.code === 300);
});

test('mailgun.js', async () => {
  const Mailgun = require('mailgun.js');
  const mg = new (Mailgun.default || Mailgun)(require('form-data')).client({ username: 'api', key: 'key-sdk', url: env.AGNT_MOCK_MAILGUN_URL });
  const r = await mg.messages.create('mg.example.com', { from: 'a@example.com', to: ['b@example.com'], subject: 'Hi', text: 'x' });
  assert.equal(r.message, 'Queued. Thank you.');
});

test('AWS SES v2', async () => {
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  process.env.AWS_ENDPOINT_URL_SESV2 = env.AWS_ENDPOINT_URL_SESV2;
  const c = new SESv2Client({ region: 'us-east-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
  const r = await c.send(new SendEmailCommand({ FromEmailAddress: 'a@example.com', Destination: { ToAddresses: ['b@example.com'] }, Content: { Simple: { Subject: { Data: 'Hi' }, Body: { Text: { Data: 'x' } } } } }));
  assert.ok(r.MessageId);
});

test('twilio, through its httpClient option', async () => {
  const twilio = require('twilio');
  const http = new twilio.RequestClient();
  const client = twilio('AC' + '0'.repeat(32), 'token', { httpClient: { request: (o) => http.request({ ...o, uri: o.uri.replace('https://api.twilio.com', env.AGNT_MOCK_TWILIO_URL) }) } });
  const m = await client.messages.create({ to: '+15551234567', from: '+15005550006', body: 'hi' });
  assert.equal(m.status, 'queued');
  await assert.rejects(client.messages.create({ to: '+15005550001', from: '+15005550006', body: 'hi' }), (e) => e.code === 21211);
  const sent = { Body: 'x', From: '+15551234567' };
  const h = hooks.twilio;
  assert.equal(twilio.validateRequest('token', h.headers['X-Twilio-Signature'], h.url, Object.fromEntries(new URLSearchParams(h.body))), true, JSON.stringify(sent));
});

test('@stripe/stripe-js loads the stand-in, and a card checkout goes through it', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><body><div id="pay"></div></body>', { url: 'http://localhost:3000/', runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = (u, o = {}) => fetch(u, { ...o, headers: { ...(o.headers || {}), Origin: 'http://localhost:3000' }, body: o.body ? new URLSearchParams(o.body.toString()) : undefined });
  const js = await (await fetch(env.AGNT_MOCK_STRIPE_URL + '/stripe.js')).text();
  w.eval(js.replace("'/__devtool_mocks/stripe'", JSON.stringify(env.AGNT_MOCK_STRIPE_URL)));
  globalThis.window = w;
  globalThis.document = w.document;
  const { loadStripe } = require('@stripe/stripe-js/pure');
  const s = await loadStripe('pk_test_sdk');
  assert.equal(w.document.querySelectorAll('script[src*="js.stripe.com"]').length, 0, 'the real Stripe.js was asked for');
  const pay = async (card) => {
    const pi = await stripe.paymentIntents.create({ amount: 700, currency: 'usd', automatic_payment_methods: { enabled: true } });
    const elements = s.elements({ clientSecret: pi.client_secret });
    elements.create('payment').mount('#pay');
    const root = w.document.querySelector('#pay [data-agnt-mock]').shadowRoot;
    for (const [n, v] of [['number', card], ['exp', '12 / 40'], ['cvc', '123']]) {
      const f = root.querySelector(`input[name=${n}]`);
      f.value = v;
      f.dispatchEvent(new w.Event('input'));
    }
    const done = s.confirmPayment({ elements, redirect: 'if_required', confirmParams: { return_url: 'http://localhost:3000/done' } });
    return { pi, done };
  };
  const good = await pay('4242 4242 4242 4242');
  const r = await good.done;
  assert.equal(r.paymentIntent && r.paymentIntent.status, 'succeeded', JSON.stringify(r.error));
  assert.equal((await stripe.paymentIntents.retrieve(good.pi.id)).status, 'succeeded');
  assert.equal((await (await pay('4000 0000 0000 0002')).done).error.code, 'card_declined');
  const auth = await pay('4000 0000 0000 3220');
  let dialog;
  for (let i = 0; i < 100 && !dialog; i++) { await new Promise((d) => setTimeout(d, 20)); dialog = w.document.querySelector('[data-agnt-mock=stripe-3ds]'); }
  [...dialog.shadowRoot.querySelectorAll('button')].find((b) => b.textContent === 'Fail authentication').click();
  assert.equal((await auth.done).error.code, 'payment_intent_authentication_failure');
  assert.throws(() => s.confirmSetup({}), /not supported/);
  assert.throws(() => w.Stripe('pk_live_x'), /live key/);
});
