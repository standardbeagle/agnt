// Upstream for the replay-testing demo: Fernway, a small plant shop's checkout.
// Three loopback servers, like a real dev setup:
//   front end  :8121  this file. Serves the two pages and their script and
//                     styles, and forwards /api/* to the backend (as a Vite
//                     dev server's proxy would). With the backend down it
//                     answers 502.
//   backend    :8122  backend.mjs, the shop's API (cart, orders).
//   rates      :8123  rates.mjs, a shipping-rates service on another origin.
// The take starts the backend and the rates service itself (so it can stop
// them on camera); the engine starts only this front end.
//
// Latency: the backend and the rates service wait before they answer
// (LATENCY in each file) so a live run waits the way it would on a real API
// and a third-party service. The demo page says so; replay's speed-up is
// measured against these servers, not claimed for every app.
//
// The page's script is served from out/app/, a working copy of app-src/ reset
// at the start of every take; the AI's scripted edits only touch the copy.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SRC = path.join(here, 'app-src');
export const APP = path.join(here, 'out', 'app');
export const PORTS = {front: 8121, backend: 8122, rates: 8123};

export function resetApp() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(APP, f));
}

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title} | Fernway</title><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"></head><body>
<header class="top"><span class="logo">Fernway</span><span class="crumb">House plants, posted</span></header>
<main>${body}</main>
<script>window.RATES = 'http://127.0.0.1:${PORTS.rates}';</script>
<script src="/app.js"></script></body></html>`;

const CHECKOUT = page('Checkout', `
<h1>Checkout</h1>
<p id="banner" class="banner" hidden></p>
<form id="order" data-testid="order-form">
  <section class="card shelf"><h2>Your plants</h2><ul id="cart" class="lines" aria-busy="true"></ul></section>
  <section class="card ship"><h2>Shipping to 97201</h2><div id="rates" class="rates" aria-busy="true"><p class="muted">Getting rates…</p></div></section>
  <section class="card totals"><dl>
    <dt>Plants</dt><dd id="subtotal">–</dd>
    <dt>Shipping</dt><dd id="shipping">–</dd>
    <dt class="grand">Total</dt><dd id="total" class="grand">–</dd>
  </dl>
  <button type="submit" id="place" data-testid="place-order" disabled>Place order</button></section>
</form>`);

const CONFIRM = page('Order confirmed', `
<h1 id="title">Order confirmed</h1>
<section class="card shelf" id="receipt" aria-busy="true"><p class="muted">Loading your order…</p></section>`);

function send(res, code, type, body) {
  res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'});
  res.end(body);
}

function forward(req, res) {
  const up = http.request({host: '127.0.0.1', port: PORTS.backend, method: req.method, path: req.url,
    headers: {...req.headers, host: `127.0.0.1:${PORTS.backend}`}}, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => send(res, 502, 'application/json', JSON.stringify({error: 'backend unavailable'})));
  req.pipe(up);
}

export function serve(port = PORTS.front) {
  if (!fs.existsSync(APP)) resetApp();
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/')) return forward(req, res);
    if (u.pathname === '/' || u.pathname === '/checkout') return send(res, 200, 'text/html; charset=utf-8', CHECKOUT);
    if (/^\/orders\/\d+$/.test(u.pathname)) return send(res, 200, 'text/html; charset=utf-8', CONFIRM);
    if (u.pathname === '/gabarito.woff2') return send(res, 200, 'font/woff2', fs.readFileSync(path.join(here, 'fonts', 'gabarito.woff2')));
    const f = {'/app.js': 'application/javascript', '/styles.css': 'text/css'}[u.pathname];
    if (f) return send(res, 200, f, fs.readFileSync(path.join(APP, u.pathname.slice(1))));
    send(res, 404, 'text/plain', 'not found');
  }).listen(port, '127.0.0.1', () => console.log(`fernway front end on ${port}`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serve(Number(process.env.PORT || PORTS.front));
}
