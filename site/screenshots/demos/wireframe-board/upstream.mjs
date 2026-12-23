// Per-demo upstream: serves this demo's working copy (seed.mjs), read from disk
// on every request. PORT comes from the engine. Loopback only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {seed, APP} from './seed.mjs';

seed();
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};
http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const name = p === '/' ? 'index.html' : p.startsWith('/api/') ? 'data/' + path.basename(p) + '.json' : path.basename(p);
  const file = path.join(APP, name);
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, {'content-type': TYPES[path.extname(file)] || 'text/plain', 'cache-control': 'no-store'});
  res.end(fs.readFileSync(file));
}).listen(Number(process.env.PORT), '127.0.0.1');
