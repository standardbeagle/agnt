// Kettle Lane, a made-up tea shop: one tea, one cart.
import http from 'node:http';
import fs from 'node:fs';
import * as cart from './cart.mjs';
import {load, save} from './data.mjs';

const PORT = Number(process.env.PORT || 18922);
const ACTIONS = {add: cart.add, code: cart.useCode, remove: cart.remove, undo: cart.undo, checkout: cart.checkOut};
const FILES = {'/': ['index.html', 'text/html; charset=utf-8'], '/tea.svg': ['tea.svg', 'image/svg+xml'],
  '/shop-400.woff2': ['shop-400.woff2', 'font/woff2'], '/shop-900.woff2': ['shop-900.woff2', 'font/woff2']};

if (!fs.existsSync(new URL('./data/cart.json', import.meta.url))) save(cart.emptyCart());

http.createServer(async (req, res) => {
  const {pathname} = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(o)); };
  if (pathname === '/api/cart') return json(200, cart.view(load()));
  const act = req.method === 'POST' && ACTIONS[pathname.replace('/api/cart/', '')];
  if (act) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const c = load();
    try { act(c, body); } catch (e) { return json(400, {error: e.message}); }
    save(c);
    return json(200, cart.view(c));
  }
  const file = FILES[pathname];
  if (!file) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {'Content-Type': file[1]});
  res.end(fs.readFileSync(new URL('./public/' + file[0], import.meta.url)));
}).listen(PORT, '127.0.0.1', () => console.log(`Kettle Lane on http://localhost:${PORT}/`));
