// Upstream for the audit-seo demo: "Northlight Observatory", a synthetic event
// page. Loopback only. Served from a per-demo working copy (out/.work/app,
// gitignored) seeded from ./app and re-read on every request, so the scripted
// AI's edits show on the next reload and ./app stays as it is.
//
// /preview draws a search result and a shared link from the tags index.html
// has at that moment. It is an illustration, not a real search engine or chat.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WORK = path.join(here, 'out', '.work', 'app');
export function resetWorkCopy() {
  fs.rmSync(WORK, {recursive: true, force: true});
  fs.cpSync(path.join(here, 'app'), WORK, {recursive: true});
}
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml'};

function preview() {
  const html = fs.readFileSync(path.join(WORK, 'index.html'), 'utf8');
  const one = (re) => (html.match(re) || [])[1] || '';
  const title = one(/<title>(.*?)<\/title>/);
  const desc = one(/<meta name="description" content="(.*?)">/);
  const ogTitle = one(/<meta property="og:title" content="(.*?)">/);
  const ogImage = one(/<meta property="og:image" content="(.*?)">/);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Link preview</title><link rel="icon" href="data:,"><style>
*{box-sizing:border-box}body{margin:0;background:#f3f4f8;color:#1c2033;font:18px/1.5 "Noto Sans",system-ui,sans-serif;padding:34px 60px;min-height:100vh}
h1{font-size:17px;color:#596080;font-weight:600;margin:0 0 22px}main{display:grid;grid-template-columns:1.35fr 1fr;gap:34px;align-items:start}
h2{font-size:15px;color:#596080;margin:0 0 10px;font-weight:600}.box{background:#fff;border-radius:16px;padding:24px 28px;box-shadow:0 2px 12px #1c203314}
.url{font-size:15px;color:#4a5170}.t{font-size:26px;line-height:1.25;color:#1a3fb0;margin:4px 0 6px}.none{color:#8a3030;font-style:italic}
.share{padding:0;overflow:hidden}.share img,.share .blank{width:100%;height:200px;display:grid;place-items:center;object-fit:cover;background:#e3e5ee}.share div.in{padding:16px 20px}.share .t{font-size:20px;color:#1c2033;font-weight:700}
</style></head><body data-ready="1"><h1>Illustration, drawn from the page's own tags</h1><main>
<section><h2>In a search result</h2><div class="box" id="search"><div class="url">northlight.example</div><div class="t">${title}</div><div>${desc || '<span class="none">no description given</span>'}</div></div></section>
<section><h2>Shared in a chat</h2><div class="box share" id="share">${ogImage ? `<img src="/${path.basename(ogImage).replace(/\.png$/, '.svg')}" alt="">` : '<div class="blank none">no picture given</div>'}<div class="in"><div class="url">northlight.example</div><div class="t">${ogTitle || '<span class="none">no title given</span>'}</div></div></div></section>
</main></body></html>`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!fs.existsSync(WORK)) resetWorkCopy();
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/preview') { res.writeHead(200, {'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store'}); res.end(preview()); return; }
    const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
    const file = path.join(WORK, name);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
    res.end(fs.readFileSync(file));
  }).listen(Number(process.env.PORT || 18540), '127.0.0.1');
}
