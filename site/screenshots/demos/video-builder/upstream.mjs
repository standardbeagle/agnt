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

// [team, merged on, title, what it means for the people who use it]
const NOTES = [
  ['design', 'Fri 4 Dec', 'New empty search page', 'See what to try when nothing matches.'],
  ['platform', 'Fri 4 Dec', 'Faster repeat builds', 'Only the code you changed is rebuilt.'],
  ['mobile', 'Thu 3 Dec', 'Uploads survive dead spots', 'Photos finish sending once you reconnect.'],
  ['design', 'Thu 3 Dec', 'Stronger dark theme', 'Forms are easier to read at night.'],
  ['platform', 'Wed 2 Dec', 'Request IDs on error pages', 'Quote the ID and support finds the fault.'],
  ['mobile', 'Tue 1 Dec', 'Push settings have moved', 'You will find them on your profile.'],
  ['design', 'Tue 1 Dec', 'Release notes filter by team', 'Show only the changes you care about.'],
  ['platform', 'Mon 30 Nov', 'Clearer health checks', 'See which service is slowing you down.'],
];

const app = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Harbor · Release notes</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  @font-face { font-family:"Big Shoulders"; src:url(/fonts/big-shoulders.woff2) format("woff2"); font-weight:100 900; font-display:block; }
  @font-face { font-family:"Public Sans"; src:url(/fonts/public-sans.woff2) format("woff2"); font-weight:100 900; font-display:block; }
  :root { --sky:#ffd5b0; --sun:#fff0d2; --sea:#25357c; --hull:#131a3d; --boot:#d9402f;
          --design:#b8215f; --platform:#2a4bd0; --mobile:#09704c; }
  * { margin:0; box-sizing:border-box; }
  body { min-height:100vh; display:flex; flex-direction:column; overflow-x:clip; font:500 17px/1.3 "Public Sans",sans-serif; color:var(--hull);
    background:radial-gradient(circle at 80% 330px,var(--sun) 0 190px,transparent 191px) var(--sky); }
  header { display:flex; align-items:baseline; gap:14px; padding:8px 40px 0; }
  header b { font:900 27px/1.25 "Big Shoulders",sans-serif; }
  main { flex:1; display:flex; flex-direction:column; }
  .top { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-end; gap:10px 28px; padding:0 40px 20px; }
  h1 { font:900 80px/1.24 "Big Shoulders",sans-serif; letter-spacing:-.01em; }
  .sub { margin-top:-3px; }
  #filters { display:flex; gap:8px; flex-wrap:wrap; }
  #filters button { font:800 22px/1 "Big Shoulders",sans-serif; letter-spacing:.01em; color:var(--hull); background:var(--sun); border:3px solid var(--hull); padding:0 16px; height:46px; cursor:pointer; }
  #filters button:hover { background:#fff; }
  #filters button[aria-pressed="true"] { background:var(--hull); color:#fff; }
  #filters button:focus-visible { outline:3px solid var(--platform); outline-offset:3px; }
  .ship { flex:1; display:grid; grid-template-columns:minmax(0,1fr) 172px minmax(0,896px) 132px minmax(0,1fr); grid-template-rows:329px 112px 1fr; }
  .bridge { grid-area:1/2; align-self:end; width:166px; height:329px; display:block; }
  #list { grid-area:1/3; list-style:none; padding:0; display:flex; flex-wrap:wrap-reverse; align-content:flex-start; gap:3px; }
  #list li { width:calc(50% - 2px); height:80px; display:flex; align-items:center; gap:14px; padding:0 8px 0 0; color:#fff;
    border:solid rgb(0 0 0/.28); border-width:3px 0 4px; background-image:repeating-linear-gradient(90deg,rgb(0 0 0/.09) 0 4px,transparent 4px 14px); }
  #list h2 { font-size:21px; line-height:1.25; font-weight:750; letter-spacing:-.01em; } #list p { font-size:16px; line-height:1.3; }
  #list li[hidden] { display:none; }
  #list.one { flex-flow:column-reverse nowrap; }
  #list.one li { width:100%; height:auto; min-height:80px; flex:1; gap:30px; padding:0 24px 0 0; }
  #list.one h2 { font-size:38px; line-height:1.15; } #list.one p { font-size:25px; }
  #list.one .tag { width:150px; } #list.one .tag b { display:none; } #list.one time { font:900 34px/1.25 "Big Shoulders",sans-serif; }
  .tag { flex:none; align-self:stretch; width:98px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px;
    background:rgb(0 0 0/.26); }
  .tag b { text-transform:capitalize; font:900 24px/1.25 "Big Shoulders",sans-serif; } time { font-size:15px; line-height:1.3; font-weight:600; white-space:nowrap; }
  #list [data-team=design] { background-color:var(--design); } #list [data-team=platform] { background-color:var(--platform); } #list [data-team=mobile] { background-color:var(--mobile); }
  .hull { grid-area:2/2/3/5; background:linear-gradient(var(--hull) 82px,var(--boot) 82px); clip-path:polygon(0 0,calc(100% - 20px) 0,calc(100% - 104px) 100%,34px 100%); }
  .bow { grid-area:1/4; align-self:end; justify-self:end; width:132px; height:27px; margin-bottom:-1px; background:var(--hull); clip-path:polygon(14px 0,100% 0,calc(100% - 20px) 100%,0 100%); }
  #count { position:relative; z-index:1; grid-area:2/2/3/4; align-self:start; justify-self:start; margin:22px 0 0 44px; color:#fff; font:800 34px/1.2 "Big Shoulders",sans-serif; }
  .sea { grid-area:3/1/4/-1; min-height:44px; background:var(--sea); margin-top:-16px; position:relative; }
  .sea::before { content:""; position:absolute; left:0; right:0; bottom:calc(100% - 1px); height:13px; background:radial-gradient(circle at 20px -8px,transparent 20px,var(--sea) 20.5px) 0 0/40px 13px repeat-x; }
  @media (max-width:900px) {
    header { padding:8px 28px 0; } .top { padding:0 28px 8px; } h1 { font-size:60px; } .sub { margin-top:-5px; }
    .ship { grid-template-columns:0 0 minmax(0,1fr) 68px 0; padding-left:28px; } .bridge { display:none; } .bow { width:68px; }
    .hull { grid-column:3/5; clip-path:polygon(0 0,calc(100% - 20px) 0,calc(100% - 70px) 100%,24px 100%); } #count { grid-column:3; margin-left:26px; }
    .sea { margin-left:-28px; min-height:31px; }
    #list li { gap:10px; } #list h2 { font-size:18px; } #list:not(.one) p { display:none; } .tag { width:84px; } .tag b { font-size:21px; } time { font-size:14px; }
    #list.one li { gap:20px; padding-right:12px; } #list.one h2 { font-size:32px; } #list.one p { font-size:22px; } #list.one .tag { width:128px; } #list.one time { font-size:29px; }
  }
  @media (max-width:560px) { header,.top { padding-left:16px; padding-right:16px; } .ship { padding-left:12px; grid-template-columns:0 0 minmax(0,1fr) 30px 0; grid-template-rows:auto 112px 1fr; } .bow { width:30px; } #list li { width:100%; } #list:not(.one) p { display:block; font-size:15px; } #list.one h2 { font-size:22px; } #list.one p { font-size:17px; } #list.one .tag { width:92px; } #list.one time { font-size:22px; } .sea { margin-left:-12px; } }
  @media (prefers-reduced-motion:no-preference) { #list li { animation:lower .32s cubic-bezier(.2,.8,.3,1) both; } @keyframes lower { from { transform:translateY(-18px); } } }
</style></head><body>
<header><b>Harbor</b><span>Release notes · week 49</span></header>
<main>
  <div class="top"><div>
  <h1>What shipped</h1>
  <p class="sub">Every change merged this week, by the team that made it.</p></div>
  <div id="filters" role="toolbar" aria-label="Filter by team">
    <button data-team="all" aria-pressed="true">All teams</button>
    <button data-team="design" aria-pressed="false">Design</button>
    <button data-team="platform" aria-pressed="false">Platform</button>
    <button data-team="mobile" aria-pressed="false">Mobile</button>
  </div></div>
  <div class="ship">
  <svg class="bridge" viewBox="0 0 156 308" aria-hidden="true"><path fill="#d9402f" d="M4 158h32v150H4z"/><path fill="#131a3d" d="M4 158h32v22H4z"/><path fill="#fff" d="M30 104h112v204H30zM14 84h142v32H14z"/><path fill="#25357c" d="M20 91h130v14H20z"/><path stroke="#fff" stroke-width="4" d="M46 84v23M72 84v23M98 84v23M124 84v23"/><path fill="none" stroke="#131a3d" stroke-width="5" d="M86 84V22M66 44h40M74 62h24"/><path fill="#d9402f" d="M78 12h16v12H78z"/><path fill="#d3d7e6" d="M30 146h112v5H30z"/><path fill="#25357c" d="M42 160h14v16h-14z"/><path fill="#25357c" d="M66 160h14v16h-14z"/><path fill="#ffc24d" d="M90 160h14v16h-14z"/><path fill="#25357c" d="M114 160h14v16h-14z"/><path fill="#d3d7e6" d="M30 187h112v5H30z"/><path fill="#25357c" d="M42 201h14v16h-14z"/><path fill="#25357c" d="M66 201h14v16h-14z"/><path fill="#25357c" d="M90 201h14v16h-14z"/><path fill="#25357c" d="M114 201h14v16h-14z"/><path fill="#d3d7e6" d="M30 228h112v5H30z"/><path fill="#25357c" d="M42 242h14v16h-14z"/><path fill="#ffc24d" d="M66 242h14v16h-14z"/><path fill="#25357c" d="M90 242h14v16h-14z"/><path fill="#25357c" d="M114 242h14v16h-14z"/><path fill="#d3d7e6" d="M30 269h112v5H30z"/><path fill="#25357c" d="M42 283h14v16h-14z"/><path fill="#25357c" d="M66 283h14v16h-14z"/><path fill="#25357c" d="M90 283h14v16h-14z"/><path fill="#ffc24d" d="M114 283h14v16h-14z"/></svg>
  <div class="bow"></div>
  <ul id="list">
${NOTES.map(([t, day, s, why]) => `    <li data-team="${t}"><span class="tag"><b>${t}</b><time>${day}</time></span><div><h2>${s}</h2><p>${why}</p></div></li>`).join('\n')}
  </ul>
  <div class="hull"></div>
  <p id="count"></p>
  <div class="sea"></div>
  </div>
</main>
<script>
  const items = [...document.querySelectorAll('#list li')];
  const count = document.getElementById('count');
  function show(team) {
    for (const b of document.querySelectorAll('#filters button')) b.setAttribute('aria-pressed', String(b.dataset.team === team));
    document.getElementById('list').classList.toggle('one', team !== 'all');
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
  @font-face { font-family:"Big Shoulders"; src:url(/fonts/big-shoulders.woff2) format("woff2"); font-weight:100 900; font-display:block; }
  @font-face { font-family:"Public Sans"; src:url(/fonts/public-sans.woff2) format("woff2"); font-weight:100 900; font-display:block; }
  * { margin:0; box-sizing:border-box; }
  html, body { height:100%; background:#131a3d; color:#d9def2; font:500 17px/1.2 "Public Sans",sans-serif; }
  body { display:flex; flex-direction:column; }
  .bar { display:flex; gap:14px; align-items:baseline; padding:12px 24px; border-bottom:6px solid #d9402f; }
  .bar b { color:#fff; font:800 26px/1 "Big Shoulders",sans-serif; }
  .stage { flex:1; display:flex; align-items:center; justify-content:center; padding:12px; min-height:0; }
  video { max-width:100%; max-height:100%; background:#000; }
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
    const font = /^\/fonts\/([a-z-]+\.woff2)$/.exec(u.pathname);
    if (font) { res.writeHead(200, {'Content-Type': 'font/woff2', 'Cache-Control': 'no-store'}); fs.createReadStream(path.join(here, 'fonts', font[1])).on('error', () => res.destroy()).pipe(res); return; }
    const html = u.pathname === '/player' ? player : app;
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(html);
  }).listen(PORT, '127.0.0.1', () => console.log(`video-builder upstream on ${PORT}`));
}
