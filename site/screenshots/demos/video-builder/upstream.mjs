// Upstream for the video-builder demo. Two pages, loopback only, PORT from
// the engine (setup.waitFor):
//   /        "Harbor · Release notes" with the team filter the scripted AI
//            just built (the feature the inner demo shows off).
//   /player  a plain player for the video the inner demo renders, served from
//            out/release-filter/out/ (gitignored) with Range support.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const INNER = path.join(here, 'out', 'release-filter');
const MEDIA = path.join(INNER, 'out');
const PORT = Number(process.env.PORT || 8111);

const NOTES = [
  ['design', 'New empty states for search and the activity feed'],
  ['platform', 'Build cache keyed on the lockfile, not the branch'],
  ['mobile', 'Offline queue retries uploads when the radio comes back'],
  ['design', 'Dark theme contrast pass on every form control'],
  ['platform', 'Request IDs in every log line and error page'],
  ['mobile', 'Push settings move into the profile screen'],
  ['design', 'Release notes filter by team'],
  ['platform', 'Health checks report the slowest dependency'],
];

const app = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Harbor · Release notes</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#0f1218; --panel:#171b24; --line:#262c3a; --txt:#e8ebf1; --mut:#97a0b1;
          --design:#c084fc; --platform:#38bdf8; --mobile:#4ade80; --acc:#f5b13d; }
  * { margin:0; box-sizing:border-box; }
  body { font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif; background:var(--bg); color:var(--txt); }
  header { display:flex; align-items:center; gap:12px; padding:18px 28px; border-bottom:1px solid var(--line); }
  .logo { width:28px; height:28px; border-radius:8px; background:linear-gradient(135deg,#f5b13d,#f97316); }
  header b { font-size:17px; } header span { color:var(--mut); font-size:14px; }
  main { max-width:860px; margin:0 auto; padding:30px 24px; }
  h1 { font-size:28px; margin-bottom:6px; }
  .sub { color:var(--mut); font-size:15px; margin-bottom:22px; }
  #filters { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:20px; }
  #filters button { font:600 14px system-ui,sans-serif; color:var(--txt); background:var(--panel); border:1px solid var(--line);
    border-radius:999px; padding:9px 16px; cursor:pointer; }
  #filters button[aria-pressed="true"] { background:var(--acc); color:#1b1405; border-color:var(--acc); }
  #list { list-style:none; padding:0; display:grid; gap:10px; }
  #list li { display:flex; align-items:center; gap:14px; background:var(--panel); border:1px solid var(--line);
    border-radius:12px; padding:15px 18px; font-size:15px; }
  #list li[hidden] { display:none; }
  .tag { flex:none; font:700 12px system-ui,sans-serif; text-transform:uppercase; letter-spacing:.06em; padding:4px 9px; border-radius:6px; color:#0f1218; }
  .t-design { background:var(--design); } .t-platform { background:var(--platform); } .t-mobile { background:var(--mobile); }
  #count { color:var(--mut); font-size:14px; margin-top:16px; }
</style></head><body>
<header><div class="logo"></div><b>Harbor</b><span>Release notes · week 49</span></header>
<main>
  <h1>What shipped</h1>
  <p class="sub">Every change merged this week, by the team that made it.</p>
  <div id="filters" role="toolbar" aria-label="Filter by team">
    <button data-team="all" aria-pressed="true">All teams</button>
    <button data-team="design" aria-pressed="false">Design</button>
    <button data-team="platform" aria-pressed="false">Platform</button>
    <button data-team="mobile" aria-pressed="false">Mobile</button>
  </div>
  <ul id="list">
${NOTES.map(([t, s]) => `    <li data-team="${t}"><span class="tag t-${t}">${t}</span>${s}</li>`).join('\n')}
  </ul>
  <p id="count"></p>
</main>
<script>
  const items = [...document.querySelectorAll('#list li')];
  const count = document.getElementById('count');
  function show(team) {
    for (const b of document.querySelectorAll('#filters button')) b.setAttribute('aria-pressed', String(b.dataset.team === team));
    let n = 0;
    for (const li of items) { const on = team === 'all' || li.dataset.team === team; li.hidden = !on; if (on) n++; }
    count.textContent = n + ' of ' + items.length + ' changes';
  }
  document.getElementById('filters').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.team); });
  show('all');
</script>
</body></html>`;

const player = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>release-filter.webm</title>
<style>
  * { margin:0; box-sizing:border-box; }
  html, body { height:100%; background:#07090d; color:#c9d1e0; font-family:system-ui,sans-serif; }
  body { display:flex; flex-direction:column; }
  .bar { display:flex; gap:14px; align-items:baseline; padding:12px 20px; font-size:14px; border-bottom:1px solid #1d2230; }
  .bar b { color:#e8ebf1; font-size:15px; } #meta { color:#8b93a7; }
  .stage { flex:1; display:flex; align-items:center; justify-content:center; padding:12px; min-height:0; }
  video { max-width:100%; max-height:100%; border-radius:6px; box-shadow:0 10px 40px #0009; background:#000; }
</style></head><body>
<div class="bar"><b>release-filter.webm</b><span id="meta">loading…</span></div>
<div class="stage"><video id="v" src="/media/release-filter.webm" muted playsinline preload="auto"></video></div>
<script>
  const v = document.getElementById('v');
  v.addEventListener('loadedmetadata', () => {
    document.getElementById('meta').textContent =
      v.videoWidth + '×' + v.videoHeight + ' · ' + Math.round(v.duration) + ' s · narrated · captions on';
  });
</script>
</body></html>`;

function sendMedia(req, res, name) {
  const file = path.join(MEDIA, path.basename(name));
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); res.end('not rendered yet'); return; }
  const type = file.endsWith('.vtt') ? 'text/vtt' : 'video/webm';
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    res.writeHead(206, {'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${st.size}`});
    fs.createReadStream(file, {start, end}).pipe(res);
    return;
  }
  res.writeHead(200, {'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': st.size});
  fs.createReadStream(file).pipe(res);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/media/')) return sendMedia(req, res, u.pathname.slice(7));
    const html = u.pathname === '/player' ? player : app;
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(html);
  }).listen(PORT, '127.0.0.1', () => console.log(`video-builder upstream on ${PORT}`));
}
