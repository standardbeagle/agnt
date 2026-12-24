// Upstream for the page-structure demo: "Harborline Ops", a synthetic port
// operations dashboard (every vessel, berth and number is invented). Served
// from a per-demo working copy (out/live/app, gitignored) seeded from ./app on
// every start and re-read on every request with no-store, so the scripted AI's
// source edits show on the next reload and ./app never changes.
//
// Loopback only; PORT comes from the engine (setup.waitFor).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const LIVE = path.join(here, 'out', 'live', 'app');
const PORT = Number(process.env.PORT) || 8493;
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};

fs.rmSync(LIVE, {recursive: true, force: true});
fs.cpSync(path.join(here, 'app'), LIVE, {recursive: true});

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const rel = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
  const file = path.join(LIVE, rel);
  if (!file.startsWith(LIVE + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
  res.end(fs.readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log(`page-structure upstream on http://127.0.0.1:${PORT}/`));
