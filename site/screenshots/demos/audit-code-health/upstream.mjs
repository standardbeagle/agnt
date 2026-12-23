// Upstream for the audit-code-health demo: "Juniper Vets", the front desk of a
// made-up clinic. Loopback only; PORT comes from the engine. Served from a
// per-demo working copy (out/.work/app) seeded from ./app and re-read on every
// request, so the scripted AI's edit (./fixed) shows on the next reload.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {patients} from './data.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEED = path.join(here, 'app');
export const FIXED = path.join(here, 'fixed');
export const WORK = path.join(here, 'out', '.work', 'app');
const PORT = Number(process.env.PORT || 18610);

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.cpSync(SEED, WORK, {recursive: true});
  return WORK;
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/patients') {
      const page = Number(u.searchParams.get('page') || 0);
      const size = Number(u.searchParams.get('size') || 10);
      const rows = page ? patients.slice((page - 1) * size, page * size) : patients;
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({total: patients.length, rows}));
      return;
    }
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(name.endsWith('.woff2') ? path.join(here, 'fonts') : WORK, name);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`audit-code-health upstream on ${PORT}`));
}
