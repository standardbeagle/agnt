// Upstream for the screen-three demo, on loopback: Tidewell Ferries, a
// synthetic six-screen booking. The app is served from a working copy
// (out/.work/app, seeded from app/ and re-read on every request), so the AI's
// scripted edits show on the next reload and app/ stays as it is.
//
//   /            the working copy
//   /try/<n>/    the app as it was reported, with fix attempt n really applied
//                (tries.mjs), for the frames of the by-hand part
//   /desk        the film's page that holds those frames (desk.html, desk.js)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {TRIES} from './tries.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(here, 'app');
export const WORK = path.join(here, 'out', '.work', 'app');
export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.cpSync(APP, WORK, {recursive: true});
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2'};
const PROMOS = {HARBOUR15: 15};

// replaceOnce edits text whose old part must occur exactly once.
export function replaceOnce(text, from, to, where) {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`${where}: old text matched ${n} times: ${from.slice(0, 60)}`);
  return text.replace(from, () => to);
}

function readFile(dir, name, edits = []) {
  const f = path.join(dir, name);
  if (!f.startsWith(dir + path.sep) || !TYPES[path.extname(f)] || !fs.existsSync(f)) return null;
  const mine = edits.filter(([file]) => file === name);
  if (!mine.length) return fs.readFileSync(f);
  return mine.reduce((s, [, from, to]) => replaceOnce(s, from, to, name), fs.readFileSync(f, 'utf8'));
}

function route(pathname) {
  if (pathname === '/desk') return ['desk.html', readFile(here, 'desk.html')];
  if (pathname === '/desk.js') return ['desk.js', readFile(here, 'desk.js')];
  const m = pathname.match(/^\/try\/(\d)\/(.*)$/);
  if (m && !TRIES[m[1]]) return ['', null];
  const name = (m ? m[2] : pathname.slice(1)) || 'index.html';
  return [name, m ? readFile(APP, name, TRIES[m[1]].edits) : readFile(WORK, name)];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, type, body) => { res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'}); res.end(body); };
    if (/(^|\/)api\/(hold|promo)$/.test(u.pathname)) {
      const percent = PROMOS[u.searchParams.get('code')] || 0;
      return setTimeout(() => send(200, 'application/json', JSON.stringify(u.pathname.endsWith('hold') ? {held: true} : {percent})), 90);
    }
    if (u.pathname === '/tries') return send(200, 'application/json', JSON.stringify({tries: TRIES.map(({name, path}) => ({name, path}))}));
    try {
      const [name, body] = route(decodeURIComponent(u.pathname));
      return body ? send(200, TYPES[path.extname(name)], body) : send(404, 'text/plain', 'not found');
    } catch (e) {
      return send(500, 'text/plain', String(e.stack || e));
    }
  }).listen(Number(process.env.PORT) || 18930, '127.0.0.1');
}
