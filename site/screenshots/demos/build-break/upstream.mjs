// Upstream for the build-break demo: the app server, serving what Vite wrote
// to app/dist (the way a backend serves a watched frontend build). Files are
// read on every request, so a clean rebuild is live on the next load. There is
// no live reload: an open page keeps showing the build it loaded. The build itself
// is `vite build --watch`, run by the agnt daemon (segments/build.mjs), so
// agnt reads its output. Loopback only; PORT comes from the engine.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'app', 'dist');
const PORT = Number(process.env.PORT) || 8061;
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const rel = url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^[/\\]+/, '');
  const file = path.join(dist, rel);
  if (!file.startsWith(dist)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, body) => {
    if (err) {
      if (rel === 'index.html') {
        // Before the first build lands: a placeholder, so the engine's
        // waitFor sees the server up.
        res.writeHead(200, {'Content-Type': 'text/html', 'Cache-Control': 'no-store'});
        return res.end('<!doctype html><title>building</title><p>Waiting for the first build…</p>');
      }
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(body);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`build-break app server on http://127.0.0.1:${PORT}/ (serving app/dist)`));
