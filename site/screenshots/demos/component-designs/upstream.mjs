// Upstream for the component-designs demo: "Rookery Bread", a synthetic bread
// club's page. Served from a per-demo working copy (out/.work/app, gitignored)
// seeded from ./app and read on every request (no-store), so the scripted AI's
// edit to index.html shows on the next reload and ./app is never touched. The
// segment's setup() resets the copy before each take. Loopback only.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(here, 'app');
export const WORK = path.join(here, 'out', '.work', 'app');
const PORT = Number(process.env.PORT || 8317);

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  fs.cpSync(SEED, WORK, {recursive: true});
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  http.createServer((req, res) => {
    const {pathname} = new URL(req.url, 'http://x');
    const file = path.join(WORK, path.normalize(pathname === '/' ? 'index.html' : pathname));
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(WORK + path.sep) || !type || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`component-designs upstream on ${PORT}`));
}
