// Upstream for the live-page-queries demo: "Trailhead Outfitters", a synthetic
// store checkout. GET /api/cart fills the order summary; POST /api/promo checks
// a code (TRAIL10 has expired: 422 with the reason). Loopback only. Served from
// a per-demo working copy (out/.work/app, gitignored) seeded from ./app and
// re-read on every request, so the scripted AI's edit shows on the next reload
// and ./app stays as it is.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WORK = path.join(here, 'out', '.work', 'app');
export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.cpSync(path.join(here, 'app'), WORK, {recursive: true});
}
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};
const CART = {items: [{name: 'Ridge 32L daypack', price: 118, qty: 1}, {name: 'Merino beanie', price: 28, qty: 1}]};
const CODES = {TRAIL10: {expired: 'TRAIL10 expired on 30 November.'}, SUMMIT5: {amount: 5, label: 'SUMMIT5 applied: $5 off.'}};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(WORK)) resetWorkCopy();
  const PORT = Number(process.env.UPSTREAM_PORT || process.env.PORT) || 18673;
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (code, body) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(body)); };
    if (u.pathname === '/api/cart' && req.method === 'GET') return setTimeout(() => json(200, CART), 90);
    if (u.pathname === '/api/promo' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let code = '';
        try { code = String(JSON.parse(raw).code || '').toUpperCase(); } catch { return json(400, {error: 'Malformed request.'}); }
        const c = CODES[code];
        setTimeout(() => {
          if (!c) return json(404, {error: `We don't recognise ${code}.`});
          if (c.expired) return json(422, {error: c.expired});
          return json(200, c);
        }, 140);
      });
      return;
    }
    if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const file = u.pathname === '/' || u.pathname === '/checkout' ? 'index.html' : u.pathname.slice(1);
    const p = path.join(WORK, path.normalize(file));
    if (!p.startsWith(WORK) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(p));
  }).listen(PORT, '127.0.0.1', () => console.log(`live-page-queries upstream on http://127.0.0.1:${PORT}/`));
}
