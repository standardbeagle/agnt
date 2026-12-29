// Fernway's API (replay-testing demo): the cart and orders. Loopback only.
// Each answer waits LATENCY ms first, like a real API under normal load.
import http from 'node:http';

const PORT = Number(process.env.PORT || 8122);
const LATENCY = {cart: 380, create: 640, order: 320};
const CART = [
  {sku: 'MON-6', name: 'Monstera deliciosa, 6" pot', qty: 1, price_cents: 3400},
  {sku: 'SNK-4', name: 'Snake plant, 4" pot', qty: 2, price_cents: 1800},
  {sku: 'POT-TC', name: 'Terracotta pot, 8"', qty: 1, price_cents: 1250},
];
const orders = new Map();
let next = 1042;

// The delivery day: 2 days for express, 7 for ground, never a Sunday or Christmas Day.
const arrives = (shipping) => {
  const d = new Date();
  d.setDate(d.getDate() + (shipping === 'express' ? 2 : 7));
  while (d.getDay() === 0 || (d.getMonth() === 11 && d.getDate() === 25)) d.setDate(d.getDate() + 1);
  return d.toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric'});
};

const json = (res, code, body) => { res.writeHead(code, {'Content-Type': 'application/json'}); res.end(JSON.stringify(body)); };
const later = (ms, fn) => setTimeout(fn, ms);

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/api/cart') return later(LATENCY.cart, () => json(res, 200, {items: CART}));
  if (req.method === 'POST' && u.pathname === '/api/orders') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => later(LATENCY.create, () => {
      let o;
      try { o = JSON.parse(body); } catch { return json(res, 400, {error: 'bad json'}); }
      const id = next++;
      orders.set(id, {id, shipping: o.shipping, items: CART, total_cents: o.total_cents, arrives: arrives(o.shipping)});
      json(res, 201, {id});
    }));
    return;
  }
  const m = /^\/api\/orders\/(\d+)$/.exec(u.pathname);
  if (req.method === 'GET' && m) {
    return later(LATENCY.order, () => {
      const o = orders.get(Number(m[1]));
      return o ? json(res, 200, o) : json(res, 404, {error: 'no such order'});
    });
  }
  json(res, 404, {error: 'not found'});
}).listen(PORT, '127.0.0.1', () => console.log(`fernway backend on ${PORT}`));
