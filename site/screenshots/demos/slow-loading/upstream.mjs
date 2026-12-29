// Upstream for the slow-loading demo: "Colvin Freight · Night shift
// board", a synthetic ops page. Loopback only; PORT comes from the engine.
//
// The page is served from a per-demo working copy (out/.work/app, gitignored)
// seeded from ./app, re-read on every request (no-store), so the scripted
// AI's source edit shows on the next reload and ./app is never touched. The
// segment's setup() resets the copy before each take.
//
// Four JSON endpoints answer after fixed delays. None of them depends on
// another; the shipped app.js just awaits them one after the other.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEED = path.join(here, 'app');
export const WORK = path.join(here, 'out', '.work', 'app');
const PORT = Number(process.env.PORT || 8151);

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  fs.cpSync(SEED, WORK, {recursive: true});
  return WORK;
}

// Delays (ms) per endpoint; the demo's numbers come from what the browser
// measures, not from this table.
export const API = {
  '/api/shift': [600, {supervisor: 'R. Okafor', started: '22:00', trailers: 14, doors: '9 of 12'}],
  '/api/routes': [900, [
    {id: 'R-12', to: 'Quarry Lane cold store', bay: 3, state: 'ok', label: 'on time'},
    {id: 'R-15', to: 'Millbrook depot', bay: 7, state: 'late', label: '18 min late'},
    {id: 'R-21', to: 'North yard shuttle', bay: 1, state: 'out', label: 'out'},
    {id: 'R-27', to: 'Airport cargo shed', bay: 10, state: 'ok', label: 'on time'},
  ]],
  '/api/drivers': [700, [
    {name: 'Dana Ruiz', route: 'R-12', unit: 214}, {name: 'Sam Patel', route: 'R-15', unit: 208},
    {name: 'Lee Chen', route: 'R-21', unit: 31}, {name: 'Ana Moretti', route: 'R-27', unit: 219},
  ]],
  '/api/alerts': [800, [
    {level: 'hi', text: 'Door 7 sensor offline since 23:40'},
    {level: '', route: 'R-15', label: '18 min late', text: 'R-15 rerouted around the Millbrook bridge works'},
  ]],
};

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(WORK)) resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const api = API[u.pathname];
    if (api) {
      setTimeout(() => {
        res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
        res.end(JSON.stringify(api[1]));
      }, api[0]);
      return;
    }
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(WORK, name);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`slow-loading upstream on ${PORT}`));
}
