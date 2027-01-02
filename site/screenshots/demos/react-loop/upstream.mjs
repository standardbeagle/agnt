// Upstream for the react-loop demo: "Harbour desk", an invented ferry harbour
// whose berth plan asks for its berths again after every render. Served from a
// working copy (out/live/app, gitignored) seeded from ./app on every start and
// re-read on every request, so the scripted edit shows on the next reload.
// fix.json is that edit; TestE2E_ReactLoop in internal/proxy applies the same.
//
//   /                 app/index.html (?react=production: the production build)
//   /api/berths       app/berths.json after 15 ms
//
// Loopback only; PORT comes from the engine (setup.waitFor). For a live demo:
//   node upstream.mjs, then agnt's proxy on http://127.0.0.1:8471
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIVE = path.join(here, 'out', 'live', 'app');
const PORT = Number(process.env.PORT) || 8471;
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.woff2': 'font/woff2'};

fs.rmSync(LIVE, {recursive: true, force: true});
fs.cpSync(path.join(here, 'app'), LIVE, {recursive: true});

http.createServer((req, res) => {
  const {pathname} = new URL(req.url, 'http://x');
  const rel = pathname === '/' ? 'index.html' : pathname === '/api/berths' ? 'berths.json' : pathname.slice(1);
  const file = path.join(LIVE, rel);
  if (!file.startsWith(LIVE + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  const send = () => {
    res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  };
  if (rel === 'berths.json') setTimeout(send, 15);
  else send();
}).listen(PORT, '127.0.0.1', () => console.log(`react-loop upstream on http://127.0.0.1:${PORT}/`));
