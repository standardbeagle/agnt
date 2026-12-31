// Upstream for the send-to-figma demo: "Overfall", a made-up site where
// visiting boats book a berth for the night. Loopback only; PORT comes from
// the engine.
//
// The app is served from a project directory seeded from ./app. It lies under
// the temp folder because its path is in the message agnt writes, which the
// film shows. `agnt run claude` runs there and agnt saves the export there.
//
// /figma is the page the "figma" segment records: figma/clip.mp4, the Figma
// editor recorded separately (see segments/figma.mjs).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEED = path.join(here, 'app');
export const PROJECT = '/tmp/overfall';
const PORT = Number(process.env.PORT || 8941);

export function resetProject() {
  fs.rmSync(PROJECT, {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  fs.cpSync(SEED, PROJECT, {recursive: true});
  fs.writeFileSync(path.join(PROJECT, '.agnt.kdl'),
    '// send-to-figma demo project: nothing to start; the take starts the proxy.\n');
  return PROJECT;
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.json': 'application/json'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(PROJECT)) resetProject();
  http.createServer((req, res) => {
    const p = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const [root, rel] = p === '/figma' ? [here, 'figma.html'] : p.startsWith('/figma/') ? [path.join(here, 'figma'), p.slice(7)]
      : [PROJECT, p === '/' ? 'index.html' : p];
    const file = path.join(root, rel), type = TYPES[path.extname(file)];
    if (!file.startsWith(root + path.sep) || !type || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    // Seeking in the clip needs byte ranges.
    const size = fs.statSync(file).size, m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const head = {'Content-Type': type, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes'};
    if (m) {
      const from = Number(m[1]), to = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (from > to) { res.writeHead(416); return res.end(); }
      res.writeHead(206, {...head, 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': to - from + 1});
      return fs.createReadStream(file, {start: from, end: to}).pipe(res);
    }
    res.writeHead(200, {...head, 'Content-Length': size});
    fs.createReadStream(file).pipe(res);
  }).listen(PORT, '127.0.0.1', () => console.log(`send-to-figma upstream on ${PORT}`));
}
