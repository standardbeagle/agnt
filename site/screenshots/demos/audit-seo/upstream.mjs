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
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

function preview() {
  const html = fs.readFileSync(path.join(WORK, 'index.html'), 'utf8');
  const one = (re) => (html.match(re) || [])[1] || '';
  const title = one(/<title>(.*?)<\/title>/);
  const desc = one(/<meta name="description" content="(.*?)">/);
  const ogTitle = one(/<meta property="og:title" content="(.*?)">/);
  const ogImage = one(/<meta property="og:image" content="(.*?)">/);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Link preview</title><link rel="icon" href="data:,"><style>
@font-face{font-family:Figtree;src:url(/figtree.woff2) format("woff2");font-weight:300 900;font-display:block}
*{box-sizing:border-box}body{margin:0;background:#fff;color:#1f2126;font:19px/1.45 Figtree,sans-serif;min-height:100vh;display:grid;grid-template-rows:auto 1fr}
h1{font-size:17px;color:#5b606b;font-weight:600;margin:0;padding:18px 56px}main{display:grid;grid-template-columns:1.3fr 1fr}
section{padding:26px 56px 40px}section:first-child{border-top:1px solid #d9dce2}section+section{background:#dbe7d3;padding-inline:44px}
h2{font-size:17px;color:#464b55;margin:0 0 16px;font-weight:700}
.ask{display:flex;align-items:center;gap:12px;margin:0 0 34px;padding:13px 20px;border:2px solid #aab0bc;border-radius:99px;font-size:20px}.ask svg{flex:none}
.url{font-size:16px;color:#4c515c}.t{font-size:28px;line-height:1.22;font-weight:600;color:#1746b8;margin:4px 0 8px;text-wrap:pretty}.none{color:#a3241c;font-weight:600}
.said{width:fit-content;margin:0 0 10px;padding:9px 16px;border-radius:14px 14px 14px 3px;background:#fff}
.share{max-width:430px;background:#fff;border-radius:3px 14px 14px 14px;overflow:hidden}.share img,.share .blank{display:grid;place-items:center;width:100%;height:234px;object-fit:cover;background:#eef0f3}.share .in{padding:14px 18px 16px}.share .t{margin-bottom:0;font-size:21px;color:#1f2126;font-weight:700}
</style></head><body data-ready="1"><h1>Illustration, drawn from the page's own tags</h1><main>
<section><h2>In a search result</h2><p class="ask"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="#4c515c" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="6.5"/><path d="M14 14l6 6"/></svg>see saturn open night</p><div class="box" id="search"><div class="url">northlight.example</div><div class="t">${title}</div><div>${desc || '<span class="none">no description given</span>'}</div></div></section>
<section><h2>Shared in a chat</h2><p class="said">Shall we take the kids?</p><div class="box share" id="share">${ogImage ? `<img src="/${path.basename(ogImage).replace(/\.png$/, '.svg')}" alt="">` : '<div class="blank none">no picture given</div>'}<div class="in"><div class="url">northlight.example</div><div class="t">${ogTitle || '<span class="none">no title given</span>'}</div></div></div></section>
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
