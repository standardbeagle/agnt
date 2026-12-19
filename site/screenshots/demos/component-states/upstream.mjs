// Upstream for component-states: Kiln, the synthetic component library an AI
// assistant built (internal/coverage/designlib/testdata/kiln), served from a
// per-demo working copy (out/.work/kiln) so the scripted AI's edit never
// touches the fixture. Every file is read on every request (no-store), so an
// edit shows on the next crawl. Loopback only; PORT comes from the engine.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.resolve(here, '..', '..', '..', '..', 'internal', 'coverage', 'designlib', 'testdata', 'kiln');
export const WORK = path.join(here, 'out', '.work', 'kiln');
const MIME = {'.html': 'text/html; charset=utf-8', '.css': 'text/css'};
const ROUTES = {'/': 'index.html', '/settings': 'settings.html', '/billing': 'billing.html'};

// keepLibrary keeps the project's .agnt/ (the design library precrawl.mjs
// built) and restores only Kiln's own files.
export function resetWorkCopy({keepLibrary = true} = {}) {
  if (!keepLibrary) fs.rmSync(WORK, {recursive: true, force: true});
  fs.mkdirSync(WORK, {recursive: true});
  for (const f of fs.readdirSync(FIXTURE)) fs.copyFileSync(path.join(FIXTURE, f), path.join(WORK, f));
  return WORK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.KEEP_WORK) resetWorkCopy();
  const PORT = Number(process.env.PORT) || 8094;
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const rel = ROUTES[u.pathname] || u.pathname.slice(1);
    const file = path.resolve(WORK, rel);
    if (!file.startsWith(WORK + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`kiln upstream on http://127.0.0.1:${PORT}/`));
}
