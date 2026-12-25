// Upstream for the redesign-component demo: "Tympan", a synthetic music venue
// in an old print works. Loopback only; PORT comes from the engine.
//
// The page is served from a per-demo project directory (out/.work/project,
// gitignored) seeded from ./app and re-read on every request (no-store), so
// the scripted AI's edits to styles.css and gig-card.js show on the next
// reload and ./app is never touched. `agnt run claude` runs in the same
// directory. The segment's setup() resets it before each take.
//
// /api/gigs and /api/buy/<id> are the live data: buying a ticket takes one off
// that gig's count, in memory, until resetGigs() (POST /api/reset).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEED = path.join(here, 'app');
export const PROJECT = path.join(here, 'out', '.work', 'project');
const PORT = Number(process.env.PORT || 8297);

// The project agnt runs in. Its .agnt.kdl declares nothing to start: the take
// starts the proxy itself, under the session. A config file is there so
// `agnt run` goes straight to the coding session instead of first-run setup.
export function resetProject() {
  fs.rmSync(PROJECT, {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  fs.cpSync(SEED, PROJECT, {recursive: true});
  fs.writeFileSync(path.join(PROJECT, '.agnt.kdl'),
    '// redesign-component demo project: nothing to start; the take starts the proxy.\n');
  return PROJECT;
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(PROJECT)) resetProject();
  const load = () => JSON.parse(fs.readFileSync(path.join(SEED, 'gigs.json'), 'utf8'));
  let gigs = load();
  const json = (res, body, code = 200) => {
    res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(body));
  };
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/gigs') return json(res, gigs);
    if (u.pathname === '/api/reset' && req.method === 'POST') { gigs = load(); return json(res, {ok: true}); }
    const buy = /^\/api\/buy\/([a-z-]+)$/.exec(u.pathname);
    if (buy && req.method === 'POST') {
      const gig = gigs.find((g) => g.id === buy[1]);
      if (!gig || !gig.left) return json(res, {error: 'sold out'}, 409);
      gig.left--;
      return json(res, gig);
    }
    const file = path.join(PROJECT, path.normalize(u.pathname === '/' ? 'index.html' : u.pathname));
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(PROJECT + path.sep) || !type || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`redesign-component upstream on ${PORT}`));
}
