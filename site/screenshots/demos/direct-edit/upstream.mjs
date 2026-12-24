// Upstream for the direct-edit demo: "Kettle & Kiln", a synthetic tea-box
// landing page. Loopback only; PORT comes from the engine.
//
// The page is served from a per-demo project directory (out/.work/project,
// gitignored) seeded from ./app and re-read on every request (no-store), so
// the scripted AI's edit to styles.css shows on the next reload and ./app is
// never touched. The same directory is where `agnt run claude` runs, so the
// session, the proxy and the source all belong to one project. The segment's
// setup() resets it before each take.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEED = path.join(here, 'app');
export const PROJECT = path.join(here, 'out', '.work', 'project');
const PORT = Number(process.env.PORT || 8277);

// The project agnt runs in. Its .agnt.kdl declares nothing to start: the take
// starts the proxy itself, under the session. A config file is there so
// `agnt run` goes straight to the coding session instead of first-run setup.
export function resetProject() {
  fs.rmSync(PROJECT, {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  fs.cpSync(SEED, PROJECT, {recursive: true});
  fs.writeFileSync(path.join(PROJECT, '.agnt.kdl'),
    '// direct-edit demo project: nothing to start; the take starts the proxy.\n');
  return PROJECT;
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(PROJECT)) resetProject();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(PROJECT, name);
    if (!TYPES[path.extname(name)] || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)], 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`direct-edit upstream on ${PORT}`));
}
