// Quince Street Bakery's server: sells a bread box, and packs one when it is
// paid for. The page is the one in the live demo (site/live/engine/apps/quince-street).
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';

const PORT = Number(process.env.SHOP_PORT);
const stripe = process.env.AGNT_MOCK_STRIPE_URL || 'https://api.stripe.com';
const secret = process.env.STRIPE_WEBHOOK_SECRET;
const customer = { name: 'Rae', email: 'rae@example.com' };
const orders = new Map();

async function charge(params) {
  const r = await fetch(stripe + '/v1/payment_intents', {
    method: 'POST',
    headers: { Authorization: 'Bearer sk_test_quince_street' },
    body: new URLSearchParams(params),
  });
  const intent = await r.json();
  if (!r.ok) throw new Error(intent.error.message);
  return intent;
}

// Stripe signs each webhook, so nobody else can mark an order paid.
function signed(header, body) {
  const parts = Object.fromEntries(String(header).split(',').map((p) => p.split('=')));
  const want = crypto.createHmac('sha256', secret).update(`${parts.t}.${body}`).digest('hex');
  return want.length === parts.v1?.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(parts.v1));
}

// The webhook's code is read again when it changes, as a framework's dev
// server does.
const webhook = () => import(`./webhook.mjs?v=${fs.statSync('webhook.mjs').mtimeMs}`);

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'], '/loaf.svg': ['loaf.svg', 'image/svg+xml'],
};

http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (pathname === '/api/checkout' && req.method === 'POST') {
      const id = 'QS-' + (118 + orders.size);
      const intent = await charge({ amount: '2400', currency: 'usd', 'metadata[order]': id, 'automatic_payment_methods[enabled]': 'true' });
      orders.set(id, { order: id, ...customer, status: 'waiting for payment', boxes_sent: 0 });
      return json(201, { order: id, client_secret: intent.client_secret });
    }
    if (pathname === '/webhooks/stripe' && req.method === 'POST') {
      if (!signed(req.headers['stripe-signature'], body)) return json(400, { error: 'bad signature' });
      const event = JSON.parse(body);
      if (event.type === 'payment_intent.succeeded') {
        await (await webhook()).paymentSucceeded(orders.get(event.data.object.metadata.order));
      }
      return json(200, { received: true });
    }
    if (pathname === '/api/orders') return json(200, [...orders.values()].reverse());
    const f = files[pathname];
    if (!f) return json(404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': f[1] });
    res.end(fs.readFileSync(f[0]));
  } catch (e) {
    console.error(e);
    json(500, { error: 'something went wrong' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Quince Street Bakery on http://localhost:${PORT}/`));
