// Quince Street Bakery's server: sells a bread box, and packs one when it is paid for.
const stripe = process.env.AGNT_MOCK_STRIPE_URL; // agnt's Stripe mock
const secret = process.env.STRIPE_WEBHOOK_SECRET;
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
async function signed(req) {
  const parts = Object.fromEntries(req.headers['stripe-signature'].split(',').map((p) => p.split('=')));
  const bytes = (s) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sum = Uint8Array.from(parts.v1.match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, sum, bytes(parts.t + '.' + req.body));
}

module.exports = async (req) => {
  if (req.path === '/api/checkout' && req.method === 'POST') {
    const id = 'QS-' + (118 + orders.size);
    const intent = await charge({ amount: '2400', currency: 'usd', 'metadata[order]': id, 'automatic_payment_methods[enabled]': 'true' });
    orders.set(id, { order: id, status: 'waiting for payment', boxes_sent: 0 });
    return { status: 201, json: { order: id, client_secret: intent.client_secret } };
  }

  if (req.path === '/webhooks/stripe' && req.method === 'POST') {
    if (!await signed(req)) return { status: 400, json: { error: 'bad signature' } };
    const event = JSON.parse(req.body);
    if (event.type === 'payment_intent.succeeded') {
      const order = orders.get(event.data.object.metadata.order);
      // Stripe may send this more than once. Only the first one packs a box.
      if (order.status !== 'paid') {
        order.status = 'paid';
        order.boxes_sent += 1;
      }
    }
    return { status: 200, json: { received: true } };
  }

  if (req.path === '/api/orders') return { status: 200, json: [...orders.values()].reverse() };
  const order = orders.get(req.path.split('/').pop());
  return order ? { status: 200, json: order } : { status: 404, json: { error: 'no such order' } };
};
