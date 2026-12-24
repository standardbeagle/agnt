// Upstream for the phone-tunnel demo: "Tidewater Ferries", a small booking
// page built for the video. On a wide screen the trip summary sits beside the
// crossings with its own Book button. On a narrow screen (600 px or less) the
// summary is not rendered; a sticky bar at the foot of the page carries Book
// instead, and its handler still reads the total from the summary panel that
// is not there: a TypeError on every tap, so the booking never happens.
//
// The app's script is served from a working copy (out/app/app.js), reset from
// app-src/ on every start, so the scripted AI's fix never touches the source
// in the repo. Loopback only; PORT comes from the engine.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SRC = path.join(here, 'app-src');
export const APP = path.join(here, 'out', 'app');
export const APP_JS = path.join(APP, 'app.js');

export function resetApp() {
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(APP, f));
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};
let seq = 4821;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetApp();
  const port = Number(process.env.PORT || 8141);
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/book' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let b = {};
        try { b = JSON.parse(body || '{}'); } catch { /* bad body */ }
        if (!b.trip || !Number.isFinite(b.cents) || b.cents <= 0) {
          res.writeHead(400, {'content-type': 'application/json'});
          res.end(JSON.stringify({error: 'trip and a positive total are required'}));
          return;
        }
        res.writeHead(201, {'content-type': 'application/json'});
        res.end(JSON.stringify({confirmation: 'TW-' + (seq++), trip: b.trip, cents: b.cents}));
      });
      return;
    }
    const name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    const file = path.join(APP, path.basename(name));
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(port, '127.0.0.1', () => console.log(`tidewater on http://127.0.0.1:${port}/`));
}
