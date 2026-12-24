// Upstream for the incident-inbox demo: a tiny dev server with a real bug.
// app/index.html and app/api.mjs are read on every request (like a dev server
// with hot reload), so when the scripted agent edits app/api.mjs the next
// request runs the edited handler. Errors are answered the way a dev error
// handler does: 500 with the exception and the source line it came from.
// Loopback only; PORT comes from the engine (setup.waitFor).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8045;
const appDir = path.join(here, 'app');

const loadAPI = async () => {
  const f = path.join(appDir, 'api.mjs');
  return import(pathToFileURL(f).href + '?v=' + fs.statSync(f).mtimeMs);
};

const send = (res, status, body) => {
  res.writeHead(status, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(body));
};

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/customers') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      let body;
      try { body = JSON.parse(raw); } catch { return send(res, 400, {error: 'malformed JSON body'}); }
      try {
        const api = await loadAPI();
        const out = api.createCustomer(body);
        setTimeout(() => send(res, out.status, out.body), 160);
      } catch (e) {
        const m = /api\.mjs[^:]*:(\d+)/.exec(e.stack || '');
        send(res, 500, {error: `${e.name}: ${e.message}`, at: m ? `api.mjs:${m[1]}` : undefined});
      }
    });
    return;
  }
  if (req.url === '/' || req.url.startsWith('/?')) {
    res.writeHead(200, {'Content-Type': 'text/html'});
    return res.end(fs.readFileSync(path.join(appDir, 'index.html'), 'utf8'));
  }
  if (req.url === '/fonts/familjen-grotesk.woff2') {
    res.writeHead(200, {'Content-Type': 'font/woff2'});
    return res.end(fs.readFileSync(path.join(appDir, 'fonts', 'familjen-grotesk.woff2')));
  }
  if (req.url === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(404); res.end('{}');
});
server.listen(PORT, '127.0.0.1', () => console.log(`incident-inbox upstream on http://127.0.0.1:${PORT}/`));
