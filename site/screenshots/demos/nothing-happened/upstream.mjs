// Upstream for the nothing-happened demo: "Relay Dispatch", a synthetic
// delivery dispatch board (all names, addresses and orders are invented).
// Served from a per-demo working copy (out/live/app, gitignored) seeded from
// ./app on every start and re-read on every request with no-store, so the
// scripted AI's source edits show on the next reload and ./app never changes.
//
//   /                              app/index.html (+ styles.css, app.js)
//   /data/orders.json, drivers.json  the board's fixed data
//   POST /api/orders/<id>/assign   {driver} → {status, driver, eta}; the board
//                                  state lives in memory, reset on start
//
// Loopback only; PORT comes from the engine (setup.waitFor).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const LIVE = path.join(here, 'out', 'live', 'app');
const PORT = Number(process.env.PORT) || 8467;
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.woff2': 'font/woff2'};

fs.rmSync(LIVE, {recursive: true, force: true});
fs.cpSync(path.join(here, 'app'), LIVE, {recursive: true});

const drivers = JSON.parse(fs.readFileSync(path.join(LIVE, 'data', 'drivers.json'), 'utf8'));
const assigned = new Map();

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, body) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(body)); };
  const m = /^\/api\/orders\/(\d+)\/assign$/.exec(u.pathname);
  if (m && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { return json(400, {error: 'malformed JSON body'}); }
      const drv = drivers.find((x) => x.id === body.driver);
      if (!drv) return json(422, {error: 'unknown driver'});
      assigned.set(m[1], drv.id);
      setTimeout(() => json(200, {order: m[1], status: 'Assigned', driver: drv.name, eta: drv.eta}), 120);
    });
    return;
  }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const rel = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
  const file = path.join(LIVE, rel);
  if (!file.startsWith(LIVE + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
  res.end(fs.readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log(`nothing-happened upstream on http://127.0.0.1:${PORT}/`));
