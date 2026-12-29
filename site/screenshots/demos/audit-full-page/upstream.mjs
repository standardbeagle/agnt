// Upstream for the audit-full-page demo: "Wendle Bike Hire", a synthetic
// booking page. Loopback only. The page is served from a per-demo working copy
// (out/.work/app, gitignored) seeded from ./app and re-read on every request,
// so the scripted AI's edits show on the next reload and ./app stays as it is.
// The JSON endpoints answer after fixed delays; none depends on another.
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

const BIKES = [
  {id: 1, name: 'Heron', note: 'Step-through, 7 gears', price: '£18 / day'},
  {id: 2, name: 'Badger', note: 'Trail bike, front shock', price: '£26 / day'},
  {id: 3, name: 'Wren', note: 'Kids, 20 inch', price: '£12 / day'},
  {id: 4, name: 'Otter', note: 'Electric, 60 km range', price: '£38 / day'},
  {id: 5, name: 'Hare', note: 'Gravel, drop bars', price: '£29 / day'},
  {id: 6, name: 'Mole', note: 'Cargo, two seats', price: '£34 / day'},
];
const api = (u) => {
  if (u.pathname === '/api/shop') return [300, {text: 'Open today until 18:00'}];
  if (u.pathname === '/api/bikes') return [350, u.searchParams.has('prices') ? BIKES : BIKES.map(({price, ...b}) => b)];
  if (u.pathname === '/api/weather') return [320, {now: '19° and dry', later: 'Light wind from the west. The river path is open.'}];
  const m = u.pathname.match(/^\/api\/bikes\/(\d)\/price$/);
  return m ? [160, {text: BIKES[m[1] - 1].price}] : null;
};
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(WORK)) resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const hit = api(u);
    if (hit) {
      setTimeout(() => { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(hit[1])); }, hit[0]);
      return;
    }
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(WORK, name);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(Number(process.env.PORT || 18510), '127.0.0.1');
}
