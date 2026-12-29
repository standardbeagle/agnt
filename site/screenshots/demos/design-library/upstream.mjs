// Upstream for the design-library demo: Larkfield, the music school site the
// docs' live demo uses too (site/live/engine/apps/larkfield), on loopback. On
// start it is copied into app/, with its page-specific styles as pages.css; the
// AI's scripted edits only ever touch that copy.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(here, '../../../live/engine/apps/larkfield');
export const APP = path.join(here, 'app');
export const CSS = path.join(APP, 'pages.css');

export function resetApp() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(SITE)) {
    const text = fs.readFileSync(path.join(SITE, f), 'utf8');
    if (f === 'drift.css') fs.writeFileSync(CSS, text.replace(/^\/\*.*\*\/\n/, ''));
    else fs.writeFileSync(path.join(APP, f), text.replace('/drift.css', '/pages.css'));
  }
}

// What a dev server's hot reload does: swap the stylesheet when it changes.
// Only pages in a frame get it, so the library's own reader sees the plain site.
const RELOAD = `<script>(function(){var l=document.querySelector('link[href="/pages.css"]'),was;
setInterval(function(){fetch('/pages.css').then(function(r){return r.text()}).then(function(t){if(was!==undefined&&t!==was)l.href='/pages.css?'+Date.now();was=t}).catch(function(){})},400)})()</script></body>`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetApp();
  http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const page = /^\/([a-z]*)$/.exec(p), css = /^\/([a-z]+\.css)$/.exec(p);
    const file = path.join(APP, page ? `${page[1] || 'index'}.html` : css ? css[1] : 'none');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    let body = fs.readFileSync(file, 'utf8');
    if (page && req.headers['sec-fetch-dest'] === 'iframe') body = body.replace('</body>', RELOAD);
    res.writeHead(200, {'Content-Type': css ? 'text/css' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(body);
  }).listen(Number(process.env.PORT || 18920), '127.0.0.1');
}
