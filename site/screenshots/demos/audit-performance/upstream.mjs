// Upstream for the audit-performance demo: "Hollin Bikes", a synthetic shop
// page. Loopback only; PORT comes from the engine.
//
// The page is served from a per-demo working copy (out/.work/app, gitignored)
// seeded from ./app and re-read on every request (no-store), so the scripted
// AI's edits show on the next reload and ./app is never touched.
//
// Two things stand in for the world outside a developer's laptop, and neither
// changes between the two measurements:
//   - every file shares one slow line: BYTES_PER_S in all, LATENCY_MS first;
//   - two widgets come from other companies, played by a second listener on
//     chat.localhost and reviews.localhost (Chromium resolves *.localhost to
//     loopback), so the browser and agnt see them as third parties.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ART = path.join(here, 'art');
export const SEED = path.join(here, 'app');
export const WORK = path.join(here, 'out', '.work', 'app');
const IMG = path.join(here, 'out', '.work', 'img');
const PORT = Number(process.env.PORT || 18600);
const WIDGET_PORT = 18601;
export const BYTES_PER_S = 2_000_000;
const LATENCY_MS = 60;
const WIDGET_MS = {'/chat.js': 1500, '/reviews.js': 900};

export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.cpSync(SEED, WORK, {recursive: true});
  return WORK;
}

// The "camera originals" (huge PNGs with sensor grain) and the right-sized
// WebP versions, both made from the committed art. The sizes on screen are
// what the browser reports, not these numbers.
function makeImages() {
  fs.mkdirSync(IMG, {recursive: true});
  const ff = (src, out, vf, ...enc) => { if (!(fs.statSync(path.join(IMG, out), {throwIfNoEntry: false})?.mtimeMs >= fs.statSync(path.join(ART, src)).mtimeMs)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(ART, src), '-vf', vf, ...enc, path.join(IMG, out)]); };
  ff('hero.webp', 'hero.png', 'scale=2940:-2,noise=alls=2:allf=t', '-frames:v', '1');
  ff('hero.webp', 'hero-960.webp', 'scale=960:-2', '-frames:v', '1', '-quality', '82');
  for (const n of ['trail', 'city', 'cargo']) {
    ff(n + '.webp', n + '.png', 'scale=2000:-2,noise=alls=1:allf=t', '-frames:v', '1');
    ff(n + '.webp', n + '-400.webp', 'scale=400:-2', '-frames:v', '1', '-quality', '82');
  }
}

// One shared line: each tick's bytes are split between the open downloads.
const line = new Set();
const TICK = 20;
setInterval(() => {
  const share = Math.max(1, Math.floor((BYTES_PER_S * TICK) / 1000 / Math.max(1, line.size)));
  for (const t of line) {
    const end = Math.min(t.body.length, t.at + share);
    t.res.write(t.body.subarray(t.at, end));
    t.at = end;
    if (t.at >= t.body.length) { line.delete(t); t.res.end(); }
  }
}, TICK);
const send = (res, type, body, delay = LATENCY_MS) => setTimeout(() => {
  res.writeHead(200, {'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store', 'Timing-Allow-Origin': '*'});
  const t = {res, body, at: 0};
  res.on('close', () => line.delete(t));
  line.add(t);
}, delay);

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2'};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  makeImages();
  http.createServer((req, res) => {
    const name = path.basename(new URL(req.url, 'http://x').pathname);
    const body = fs.readFileSync(path.join(here, 'widgets', name in {'chat.js': 1, 'reviews.js': 1} ? name : 'chat.js'));
    send(res, TYPES['.js'], body, WIDGET_MS['/' + name] || LATENCY_MS);
  }).listen(WIDGET_PORT, '127.0.0.1');
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = [path.join(WORK, name), path.join(IMG, name)].find((f) => fs.existsSync(f));
    if (!file) { res.writeHead(404); res.end('not found'); return; }
    send(res, TYPES[path.extname(name)] || 'application/octet-stream', fs.readFileSync(file));
  }).listen(PORT, '127.0.0.1', () => console.log(`audit-performance upstream on ${PORT}`));
}
