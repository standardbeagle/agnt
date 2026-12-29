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
@font-face { font-family:"Anybody"; font-weight:100 900; font-stretch:50% 150%; font-display:swap; src:url(/fonts/anybody.woff2) format("woff2"); }
@font-face { font-family:"Schibsted Grotesk"; font-weight:400 900; font-display:swap; src:url(/fonts/schibsted-grotesk.woff2) format("woff2"); }
:root { --ground:#282523; --ticket:#dea53c; --ink:#1f1a14; --text:#f6f1e8; --mut:#b9b0a4; --deep:#6b430a; --line:#575049; }
* { box-sizing:border-box; margin:0; }
body { font:18px/1.45 "Schibsted Grotesk",sans-serif; background:var(--ground); color:var(--text); }
.top { display:flex; align-items:baseline; gap:12px; height:60px; padding:15px 40px 0; }
.top b { font:800 24px/1.2 "Anybody",sans-serif; font-stretch:125%; }
.top em { margin-left:auto; font-style:normal; }
.wrap { container-type:inline-size; padding:0 40px; display:grid; grid-template-columns:minmax(0,1fr) 306px; align-items:start; }
/* one paper ticket: the request, a line of perforations, and its stub */
.face, .side { height:357px; background:var(--ticket); color:var(--ink); }
.face { padding:26px 40px 0 44px; --r:9px; mask:radial-gradient(circle var(--r) at 0 50%,#0000 97%,#000) 0 0/100% 29.75px; }
/* the stub stays in view beside the activity, so the status always shows */
.side { position:sticky; top:20px; padding:26px 40px 0 38px; mask:radial-gradient(circle 9px at 100% 50%,#0000 97%,#000) 0 0/100% 29.75px; }
.side::before { content:""; position:absolute; left:-3px; top:0; bottom:0; border-left:6px dotted var(--ground); }
.key { font:900 60px/.86 "Anybody",sans-serif; font-stretch:150%; letter-spacing:-.045em; margin-left:-3px; }
h1 { font-size:45px; line-height:1.04; font-weight:800; letter-spacing:-.035em; margin:20px 0 18px; text-wrap:balance; }
.ask { list-style:none; padding:0; font-size:20px; font-weight:500; display:grid; gap:9px; width:max-content; }
.ask li { display:flex; align-items:center; gap:14px; line-height:1.3; }
/* each requirement is ticked once its work is up for review */
.ask li::before { content:""; flex:none; width:26px; height:26px; border:3px solid var(--ink); background:#0000 center/18px no-repeat; }
.ask.built li::before { background-color:var(--ink); background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 18 18'%3E%3Cpath d='M2 9.5 7 14 16 4' fill='none' stroke='%23dea53c' stroke-width='3.4'/%3E%3C/svg%3E"); }
.status { font-size:17px; }
#status { display:inline-block; font:900 36px/1.15 "Anybody",sans-serif; font-stretch:75%; }
.punch { list-style:none; padding:0; margin:10px 0 10px; display:grid; gap:3px; }
.punch li { display:flex; align-items:center; gap:12px; font-size:17px; line-height:28px; }
.punch li::before { content:""; box-sizing:border-box; flex:none; width:28px; height:28px; border-radius:50%; border:3px dashed var(--deep); }
.punch li.on { font-weight:700; }
.punch li.on::before { border:0; background:var(--ground); box-shadow:inset 2px 3px 0 var(--deep); }
.fact { display:flex; justify-content:space-between; gap:12px; padding:5px 0; border-top:2px solid var(--deep); font-size:16px; }
.fact span:last-child { font-weight:700; text-align:right; }
h2 { font-size:22px; font-weight:800; letter-spacing:-.02em; margin:18px 0 0; }
main { padding-right:0; }
.act, .say { padding:0 40px 0 44px; } h2 { padding-left:44px; }
.c { display:grid; grid-template-columns:170px minmax(0,1fr); gap:20px; padding:11px 0; }
.c + .c { border-top:2px solid var(--line); }
.who { font-weight:800; } .who i { display:block; font-style:normal; font-weight:400; color:var(--mut); }
.link { display:inline-block; margin-top:12px; padding:12px 22px; background:var(--ticket); color:var(--ink); font-size:20px; font-weight:700; text-decoration:none; }
.link:hover, .say button:hover { background:#f0be60; }
.say { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:12px; position:sticky; bottom:0; padding-top:12px; padding-bottom:28px; background:var(--ground); }
.say textarea { font:inherit; color:var(--text); padding:13px 16px; border:3px solid var(--mut); border-radius:0; background:#1b1917; height:58px; resize:none; }
.say textarea::placeholder { color:var(--mut); opacity:1; }
.say button { font:inherit; font-weight:700; padding:0 26px; border:0; background:var(--ticket); color:var(--ink); cursor:pointer; }
:focus-visible { outline:4px solid #fff; outline-offset:2px; }
/* a narrow window: smaller type on the ticket, and each name above its comment */
@container (max-width:900px) {
  h1 { font-size:30px; margin:16px 0 14px; }
  .ask { width:auto; font-size:17px; }
  .c { grid-template-columns:minmax(0,1fr); gap:4px; }
  .who i { display:inline; margin-left:10px; }
}
@media (prefers-reduced-motion: no-preference) { .new { animation:drop .4s ease-out; } .punch li.just::before { animation:punch .35s ease-out; } }
@keyframes drop { from { transform:translateY(-12px); } }
@keyframes punch { from { transform:scale(1.5); } }
</style></head>
<body>
<div class="top"><b>Tickets</b><span>Lumenfold web team</span><em>Signed in as Maya Lind</em></div>
<div class="wrap">
  <main class="card">
    <div class="face">
      <div class="key" id="key"></div>
      <h1 id="title"></h1>
      <ol class="ask" id="ask"></ol>
    </div>
    <h2>Activity</h2>
    <div class="act" id="act"></div>
    <form class="say" id="say"><textarea id="msg" aria-label="Your comment" placeholder="Add a comment"></textarea><button type="submit">Comment</button></form>
  </main>
  <aside class="side">
    <div class="status">Status</div>
    <div id="status"></div>
    <ol class="punch" id="punch" aria-hidden="true"></ol>
    <div class="fact"><span>From</span><span id="req"></span></div>
    <div class="fact"><span>With</span><span>Dev and Claude</span></div>
    <div class="fact"><span>Release</span><span id="rel">None yet</span></div>
  </aside>
</div>
<script>
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const STEPS = ${JSON.stringify(STATUSES)};
const $ = (id) => document.getElementById(id);
let seen = 0;
async function draw() {
  const t = await (await fetch('/api/ticket', {cache: 'no-store'})).json();
  $('key').textContent = t.id; $('title').textContent = t.title;
  $('ask').innerHTML = t.body.map((b) => '<li>' + esc(b) + '</li>').join('');
  $('ask').classList.toggle('built', STEPS.indexOf(t.status) > 1);
  if ($('status').textContent !== t.status) {
    // the four stages by name, a hole punched beside each one the ticket has reached
    $('status').textContent = t.status;
    $('punch').innerHTML = STEPS.map((s, i) => '<li class="' + (i <= STEPS.indexOf(t.status) ? 'on' : '') + (s === t.status ? ' just' : '') + '">' + s + '</li>').join('');
  }
  $('req').textContent = t.requester.name + ', ' + t.requester.role;
  $('rel').textContent = t.release || 'None yet';
  if (t.activity.length !== seen) {
    $('act').innerHTML = t.activity.map((a, i) => '<div class="c' + (i >= seen && seen ? ' new' : '') + '"><div class="who">' + esc(a.who) + '<i>' + esc(a.at) + '</i></div><div><div>' + esc(a.text) + '</div>' +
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
  await draw();
  scrollTo(0, document.documentElement.scrollHeight);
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
  if (/^\/fonts\/[a-z-]+\.woff2$/.test(u.pathname)) { res.writeHead(200, {'Content-Type': 'font/woff2'}); return res.end(fs.readFileSync(path.join(import.meta.dirname, u.pathname))); }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  json(res, 404, {error: 'not found'});
}).listen(TRACKER_PORT, '127.0.0.1', () => console.log(`ticket tracker on http://127.0.0.1:${TRACKER_PORT}/`));
