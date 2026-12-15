// Upstream for the audit-security demo: "Copperline Roasters", a synthetic
// supplier portal. Loopback only. Served from a per-demo working copy
// (out/.work/app, gitignored) seeded from ./app and re-read on every request,
// so the scripted AI's edits show on the next reload and ./app stays as it is.
import crypto from 'node:crypto';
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
export const COOKIE = 'copperline_session';
const sessions = new Set();
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(WORK)) resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (code, body, headers = {}) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers}); res.end(JSON.stringify(body)); };
    // Where the fixed page signs in: the session id goes into a cookie that page
    // scripts can't read. The demo has no accounts, so anyone is signed in. A
    // real site adds Secure, which needs https.
    if (u.pathname === '/api/session' && req.method === 'POST') {
      const id = crypto.randomUUID();
      sessions.add(id);
      json(200, {signedIn: true}, {'Set-Cookie': `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`});
      return;
    }
    // Where the fixed page takes a payment: only with a session cookie, and the
    // key stays here, on the server.
    if (u.pathname === '/api/charge' && req.method === 'POST') {
      const id = (req.headers.cookie || '').split(/;\s*/).filter((c) => c.startsWith(COOKIE + '=')).map((c) => c.slice(COOKIE.length + 1))[0];
      if (sessions.has(id)) json(200, {status: 'Paid'}); else json(401, {status: 'Sign in first'});
      return;
    }
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(WORK, name);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(Number(process.env.PORT || 18530), '127.0.0.1');
}
