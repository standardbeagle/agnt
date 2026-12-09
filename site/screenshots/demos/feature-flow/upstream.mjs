// Upstreams for feature-flow, in one process:
//   - the dev server: the Lumen Studio showcase upstream serving this demo's
//     working copy (seed.mjs), PORT from the engine (demo.json's waitFor);
//   - a small ticket tracker on TRACKER_PORT (default 8068): one ticket page
//     and a JSON API the scripted AI calls, the way a coding assistant would
//     call a real tracker's API. The page polls it, so a comment or a status
//     change shows up without a reload.
// Loopback only. Everything here is invented and fixed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {seed, SHOWCASE, APP, TICKETS} from './seed.mjs';

seed();
process.env.APP_DIR = APP;
process.env.HERO_DELAY_MS = '0';
await import(path.join(SHOWCASE, 'upstream.mjs'));

const TRACKER_PORT = Number(process.env.TRACKER_PORT) || 8068;
const read = () => JSON.parse(fs.readFileSync(TICKETS, 'utf8'));
const write = (t) => fs.writeFileSync(TICKETS, JSON.stringify(t, null, 2));
const STATUSES = ['Open', 'In progress', 'In review', 'Released'];

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tickets · Lumenfold</title>
<style>
:root { --bg:#f5f6f8; --card:#fff; --ink:#1d2330; --mut:#667085; --line:#e4e7ec; --acc:#3d5afe; --ok:#12805c; --warn:#b54708; }
* { box-sizing:border-box; margin:0; }
body { font: 15px/1.5 ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); }
.top { display:flex; align-items:center; gap:14px; padding:14px 28px; background:#111827; color:#e5e7eb; font-size:14px; }
.top b { color:#fff; font-size:16px; letter-spacing:.2px; }
.top span { opacity:.65; }
.top em { margin-left:auto; font-style:normal; opacity:.75; }
.say { display:grid; grid-template-columns:36px 1fr auto; gap:12px; margin-top:16px; align-items:start; }
.say textarea { font:inherit; padding:10px 12px; border:1px solid var(--line); border-radius:10px; min-height:44px; resize:none; }
.say button { font:inherit; font-weight:600; padding:10px 18px; border-radius:10px; border:0; background:var(--acc); color:#fff; cursor:pointer; }
.wrap { max-width:1120px; margin:0 auto; padding:28px; display:grid; grid-template-columns:minmax(0,1fr) 300px; gap:24px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:24px 28px; }
.key { color:var(--mut); font-size:13px; font-weight:600; letter-spacing:.04em; }
h1 { font-size:26px; line-height:1.25; margin:6px 0 16px; }
.ask { padding-left:20px; display:grid; gap:6px; font-size:16px; }
h2 { font-size:13px; text-transform:uppercase; letter-spacing:.08em; color:var(--mut); margin:26px 0 12px; }
.act { display:grid; gap:12px; }
.c { display:grid; grid-template-columns:36px 1fr; gap:12px; }
.av { width:36px; height:36px; border-radius:50%; display:grid; place-items:center; font-weight:700; font-size:13px; color:#fff; background:#7c3aed; }
.av.ai { background:#d97757; }
.av.dev { background:#0e7490; }
.bub { border:1px solid var(--line); border-radius:10px; padding:10px 14px; background:#fbfcfd; }
.who { font-weight:600; font-size:14px; } .who i { font-style:normal; color:var(--mut); font-weight:400; margin-left:6px; }
.bub a.link { display:inline-flex; align-items:center; gap:8px; margin-top:8px; padding:8px 14px; border-radius:8px; background:#eef1ff; color:var(--acc); font-weight:600; text-decoration:none; border:1px solid #d6ddff; }
.side .row { display:flex; justify-content:space-between; padding:10px 0; border-bottom:1px solid var(--line); font-size:14px; }
.side .row:last-child { border-bottom:0; }
.pill { padding:2px 10px; border-radius:999px; font-size:13px; font-weight:600; background:#eef2f6; color:#344054; }
.pill.s-In.progress, .pill.s-In-progress { background:#fff4e5; color:var(--warn); }
.pill.s-In-review { background:#eef1ff; color:var(--acc); }
.pill.s-Released { background:#e7f6ef; color:var(--ok); }
.new { animation: pop .5s ease-out; }
@keyframes pop { from { transform: translateY(6px); opacity:0; } to { transform:none; opacity:1; } }
</style></head>
<body>
<div class="top"><b>Tickets</b><span>Lumenfold · Web</span><em>Signed in as Maya Lind</em></div>
<div class="wrap">
  <main class="card">
    <div class="key" id="key"></div>
    <h1 id="title"></h1>
    <ol class="ask" id="ask"></ol>
    <h2>Activity</h2>
    <div class="act" id="act"></div>
    <form class="say" id="say"><div class="av">ML</div><textarea id="msg" placeholder="Add a comment"></textarea><button type="submit">Comment</button></form>
  </main>
  <aside class="card side">
    <div class="row"><span>Status</span><span class="pill" id="status"></span></div>
    <div class="row"><span>Requester</span><span id="req"></span></div>
    <div class="row"><span>Assignee</span><span>Dev + Claude</span></div>
    <div class="row"><span>Release</span><span id="rel">–</span></div>
  </aside>
</div>
<script>
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const initials = (n) => n.split(' ').map((w) => w[0]).join('').slice(0, 2);
const $ = (id) => document.getElementById(id);
let seen = 0;
async function draw() {
  const t = await (await fetch('/api/ticket', {cache: 'no-store'})).json();
  $('key').textContent = t.id; $('title').textContent = t.title;
  $('ask').innerHTML = t.body.map((b) => '<li>' + esc(b) + '</li>').join('');
  $('status').textContent = t.status; $('status').className = 'pill s-' + t.status.replace(/ /g, '-');
  $('req').textContent = t.requester.name + ' · ' + t.requester.role;
  $('rel').textContent = t.release || '–';
  if (t.activity.length !== seen) {
    $('act').innerHTML = t.activity.map((a, i) => '<div class="c' + (i >= seen && seen ? ' new' : '') + '"><div class="av ' + (a.kind || '') + '">' + esc(initials(a.who)) + '</div><div class="bub">' +
      '<div class="who">' + esc(a.who) + '<i>' + esc(a.at) + '</i></div><div>' + esc(a.text) + '</div>' +
      (a.link ? '<a class="link" href="' + esc(a.link) + '">' + esc(a.linkText || a.link) + '</a>' : '') + '</div></div>').join('');
    seen = t.activity.length;
  }
}
$('say').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('msg').value.trim();
  if (!text) return;
  const at = new Date().toTimeString().slice(0, 5);
  await fetch('/api/ticket/comments', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({who: 'Maya Lind', at, text})});
  $('msg').value = '';
  draw();
});
draw(); setInterval(draw, 700);
</script>
</body></html>`;

const json = (res, code, body) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((done) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { try { done(JSON.parse(b || '{}')); } catch { done(null); } }); });

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, {'Content-Type': 'text/html', 'Cache-Control': 'no-store'}); return res.end(PAGE); }
  if (req.method === 'GET' && u.pathname === '/api/ticket') return json(res, 200, read());
  if (req.method === 'POST' && u.pathname === '/api/ticket/comments') {
    const c = await body(req);
    if (!c || !c.who || !c.text) return json(res, 400, {error: 'who and text are required'});
    const t = read();
    t.activity.push({who: c.who, kind: c.kind || '', at: c.at || '', text: c.text, link: c.link || '', linkText: c.linkText || ''});
    write(t);
    return json(res, 201, {count: t.activity.length});
  }
  if (req.method === 'POST' && u.pathname === '/api/ticket/status') {
    const c = await body(req);
    if (!c || !STATUSES.includes(c.status)) return json(res, 400, {error: 'status must be one of ' + STATUSES.join(', ')});
    const t = read();
    t.status = c.status;
    if (c.release) t.release = c.release;
    write(t);
    return json(res, 200, {status: t.status});
  }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  json(res, 404, {error: 'not found'});
}).listen(TRACKER_PORT, '127.0.0.1', () => console.log(`ticket tracker on http://127.0.0.1:${TRACKER_PORT}/`));
