// Upstream for the any-tool-incidents demo: "Hollow Row Seeds", a synthetic
// seed catalog with a live search box. Loopback only; PORT comes from the
// engine.
//
// The page is served from a per-demo working copy (out/.work/app, gitignored)
// seeded from ./app and re-read on every request (no-store), so the stand-in
// tool's edit shows on the next reload and ./app is never touched. The
// segment's setup() resets the copy before each take.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEED = path.join(here, 'app');
export const WORK = path.join(here, 'out', '.work', 'app');
const PORT = Number(process.env.PORT || 8181);

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  fs.cpSync(SEED, WORK, {recursive: true});
  return WORK;
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(WORK)) resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(WORK, name);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`any-tool-incidents upstream on ${PORT}`));
}
