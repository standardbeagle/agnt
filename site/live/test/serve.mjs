// Serves site/static under /agnt/ the way GitHub Pages does, for the live
// demos' tests and local use: node site/live/test/serve.mjs [port]
// BUILD=1 serves site/build and refuses a demo file asked for without its
// version, which on the public site could come from an earlier deploy.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), process.env.BUILD ? '../../build' : '../../static');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };

export function serve(port = 0) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    let file = path.join(ROOT, p.replace(/^\/agnt\//, '/'));
    if (!p.startsWith('/agnt/') || !file.startsWith(ROOT)) file = '';
    if (process.env.BUILD && /^\/agnt\/live\/.*\.(js|css|json|bin)$/.test(p) && !url.searchParams.has('v')) file = '';
    // GitHub Pages prefers x.html to the folder x/, which holds a redirect.
    if (file && !p.endsWith('/') && fs.existsSync(file + '.html')) file += '.html';
    if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!file || !fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.maxConnections = 200;
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await serve(+process.argv[2] || 0);
  console.log('http://127.0.0.1:' + s.address().port + '/agnt/live/design-library');
}
