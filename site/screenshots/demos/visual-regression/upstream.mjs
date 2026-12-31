// Upstream for the visual-regression demo: "Nightjar Observatory", the made-up
// visitor site of a small observatory. Four pages share app/nightjar.css.
// Loopback only; PORT comes from the engine. Served from a per-demo working
// copy (out/live/app) seeded from ./app and re-read on every request, so the
// scripted AI's edit shows on the next load. out/live is also the proxy's
// project, so the screenshots agnt saves stay in there.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const LIVE = path.join(here, 'out', 'live');
export const APP = path.join(LIVE, 'app');
const PORT = Number(process.env.PORT || 18650);
const PAGES = {'/': 'index.html', '/ticket': 'ticket.html', '/visit': 'visit.html', '/join': 'join.html'};
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml'};

export function resetWorkCopy() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.cpSync(path.join(here, 'app'), APP, {recursive: true});
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  http.createServer((req, res) => {
    const {pathname} = new URL(req.url, 'http://x');
    const name = PAGES[pathname] || path.basename(pathname);
    const file = path.join(APP, name);
    if (!name || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`visual-regression upstream on ${PORT}`));
}
