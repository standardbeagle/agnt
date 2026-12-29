// Upstream for the persona-handoff film: "Harbor Desk", an equipment request
// flow the coding assistant has just built. Three people take part: Riley
// (employee) asks for a laptop, Morgan (manager) approves it, Sam (IT) ships
// it. The app signs in through agnt's dev OIDC issuer on the dev proxy
// (authorization code flow, confidential client "desk-web", userinfo for the
// person and their roles) and keeps its own cookie session, as a real app
// would. The request page polls its request every second, so another
// person's step shows up live. Everything is invented; state is in memory.
// Loopback only.
import fs from 'node:fs';
import http from 'node:http';

const PORT = Number(process.env.PORT) || 8071;
// The origin the browser (and agnt's handoffs) reach the app on: the dev
// proxy. The issuer lives there too, under /__agnt/oidc.
const PROXY = (process.env.PROXY_URL || `http://127.0.0.1:${process.env.PROXY_PORT || 18241}/`).replace(/\/$/, '');
const CLIENT = 'desk-web';
const SECRET = 'dev-only';

const sessions = new Map(); // sid -> {email, name, roles}
let seq = 0;
const now = () => new Date().toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
const requests = new Map([[42, {
  id: 42, item: '14-inch laptop', reason: 'My current one will not hold a charge past an hour.', by: 'Riley',
  status: 'submitted', events: [{at: '09:12', who: 'Riley', what: 'Submitted the request'}],
}]]);

const STEPS = [
  {key: 'submitted', who: 'Riley', role: 'employee', label: 'Submitted'},
  {key: 'approved', who: 'Morgan', role: 'manager', label: 'Manager approval'},
  {key: 'shipped', who: 'Sam', role: 'IT', label: 'IT ships it'},
];

const CSS = `@font-face { font-family:"Zilla Slab"; font-weight:400; font-display:block; src:url(/fonts/zilla-slab-400.woff2) format("woff2"); }
@font-face { font-family:"Zilla Slab"; font-weight:700; font-display:block; src:url(/fonts/zilla-slab-700.woff2) format("woff2"); }
:root { --desk:#a9c3d4; --ink:#24262e; --kraft:#e2b06a; --fold:#d29c52; --line:#6d4a1c; --string:#c4242b; --stamp:#3b2a9c; }
* { margin:0; box-sizing:border-box; }
body { font:18px/1.3 "Zilla Slab", serif; background:var(--desk); color:var(--ink); }
.top { display:flex; align-items:center; gap:34px; height:62px; padding:0 40px; font-size:19px; background:#fff; border-bottom:3px solid var(--ink); }
.logo { display:flex; align-items:center; gap:10px; font-weight:700; font-size:28px; letter-spacing:-.02em; }
.logo svg { width:40px; height:34px; }
.nav { display:flex; gap:24px; font-weight:700; }
.nav .on { box-shadow:0 5px 0 var(--string); }
.me { margin-left:auto; display:flex; align-items:center; gap:10px; }
.me svg { width:40px; height:40px; border-radius:50%; background:var(--desk); }
.wrap { display:grid; grid-template-columns:400px minmax(0, 1fr); gap:56px; padding:14px 40px 30px; }
/* the memo slip, clipped */
.memo { position:relative; align-self:start; margin-top:24px; background:#fff; padding:34px 24px 24px; box-shadow:7px 8px 0 #7f9db1; }
.memo .clip { position:absolute; top:-20px; right:34px; width:26px; height:66px; }
h2 { font-size:27px; line-height:1.1; letter-spacing:-.02em; margin-bottom:12px; }
textarea { display:block; width:100%; height:176px; border:0; padding:5px 4px 0; font:inherit; font-size:21px; line-height:35px; color:var(--ink); resize:none;
  background:repeating-linear-gradient(#fff 0 33px, #7f9db1 33px 35px); }
textarea::placeholder { color:#5a6470; opacity:1; }
textarea:focus-visible, .send:focus-visible { outline:3px solid var(--stamp); outline-offset:3px; }
.hint { margin:12px 0 16px; }
.send { background:var(--stamp); color:#fff; border:0; padding:11px 24px; font:inherit; font-size:20px; font-weight:700; cursor:pointer; }
.send:hover { background:#271b70; }
/* the inter-office envelope */
.env { position:relative; margin-top:128px; background:var(--kraft); box-shadow:9px 10px 0 #7f9db1; }
.laptop { position:absolute; z-index:0; right:42px; bottom:calc(100% - 26px); width:236px; }
.flap { position:relative; z-index:1; display:block; width:100%; height:64px; margin-top:0; }
.about { position:absolute; left:0; right:290px; bottom:calc(100% + 12px); }
h1 { font-size:54px; line-height:.95; letter-spacing:-.04em; }
.reason { margin-top:8px; font-size:20px; line-height:1.25; text-wrap:balance; }
.route { padding:6px 28px 24px; }
.now { display:flex; align-items:baseline; gap:14px; margin-bottom:12px; }
.pill { display:inline-block; padding:3px 12px 4px; font-size:22px; font-weight:700; background:#fff; }
.pill.shipped { background:var(--stamp); color:#fff; }
.tie { position:absolute; z-index:2; right:44px; top:12px; width:60px; height:92px; }
.steps { list-style:none; padding:0; display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); border:3px solid var(--line); }
.step { position:relative; padding:12px 14px 12px; min-height:266px; }
.step + .step { border-left:3px solid var(--line); }
.step h3 { font-size:22px; line-height:1.1; }
.step p { min-height:46px; margin-top:4px; font-size:17px; line-height:1.3; }
.face { display:block; width:132px; height:132px; margin:4px auto 0; --skin:#d29c52; --hair:#a97630; --top:#bd8740; --pale:#e2b06a; --mark:#6d4a1c; }
.step.done { background:#f3d7a8; }
.step.done .face, .me svg { --mark:#24262e; --pale:#fff; }
.step.done .riley, .me .riley { --skin:#f0b795; --hair:#a53a1c; --top:#2f7f8f; }
.step.done .morgan, .me .morgan { --skin:#8a5232; --hair:#24262e; --top:#c4242b; }
.step.done .sam, .me .sam { --skin:#dba070; --hair:#4b3426; --top:#e8e3d6; }
.stamp { position:absolute; right:8px; bottom:10px; width:118px; height:66px; color:var(--stamp); transform:rotate(-9deg); }
.step:nth-child(2) .stamp { transform:rotate(7deg); }
.flash { animation:flash 1.6s ease-out; }
@keyframes flash { 0% { background:#ffe14d; } 100% { background:#fff; } }
@media (prefers-reduced-motion: reduce) { .flash { animation:none; } }
@media (max-width: 1000px) { .wrap { grid-template-columns:minmax(0, 1fr); } .env { grid-row:1; } }
`;

// The three people, drawn once: colour arrives when their step is done.
const FACES = {
  Riley: '<path fill="var(--hair)" d="M26 62C20 20 40 8 62 8s40 14 34 54l6 26H20Z"/><path fill="var(--top)" d="M8 120c2-24 20-32 52-32s50 8 52 32Z"/><path fill="var(--skin)" d="M50 74h20v18q-10 10-20 0ZM36 46q0-24 24-24t24 24v10q0 26-24 26T36 56Z"/><path fill="var(--hair)" d="M34 50q2-30 28-32 24 2 24 30-18-2-30-14-6 12-22 16Z"/><path fill="none" stroke="var(--mark)" stroke-width="3" stroke-linecap="round" d="M50 54v3M70 54v3M52 68q8 7 16 0"/>',
  Morgan: '<circle cx="60" cy="20" r="15" fill="var(--hair)"/><path fill="var(--top)" d="M8 120c2-24 20-32 52-32s50 8 52 32Z"/><path fill="var(--pale)" d="m46 89 14 18 14-18-14-4Z"/><path fill="var(--skin)" d="M50 74h20v16l-10 12-10-12ZM36 48q0-24 24-24t24 24v8q0 26-24 26T36 56Z"/><path fill="var(--hair)" d="M34 52c-2-22 10-32 26-32s28 10 26 32q-6-18-26-18T34 52Z"/><path fill="none" stroke="var(--mark)" stroke-width="3" stroke-linecap="round" d="M50 55v2M70 55v2M53 68q7 5 14 0"/><path fill="none" stroke="var(--pale)" stroke-width="3" d="M42 49h15v14H42ZM63 49h15v14H63ZM57 54h6"/>',
  Sam: '<path fill="var(--top)" d="M8 120c2-24 20-32 52-32s50 8 52 32Z"/><path fill="none" stroke="var(--mark)" stroke-width="4" d="M44 89q16 34 32 0M60 106v14"/><path fill="var(--skin)" d="M50 74h20v16q-10 8-20 0ZM36 46q0-24 24-24t24 24v10q0 26-24 26T36 56Z"/><path fill="var(--hair)" d="M34 46q-4-32 26-32t26 32l-6-10H40ZM36 56q4 10 12 8h24q8 2 12-8 2 30-24 30T36 56Z"/><path fill="none" stroke="var(--pale)" stroke-width="3" stroke-linecap="round" d="M54 71q6 4 12 0"/><path fill="none" stroke="var(--mark)" stroke-width="3" stroke-linecap="round" d="M50 50v3M70 50v3"/><path fill="none" stroke="var(--mark)" stroke-width="5" d="M34 50C30 0 90 0 86 50"/><path fill="var(--mark)" d="M28 44h11v18H28ZM81 44h11v18H81Z"/>',
};
const face = (who) => '<svg class="face ' + who.toLowerCase() + '" viewBox="0 0 120 120" aria-hidden="true">' + (FACES[who] || '') + '</svg>';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

function page(me, r) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Request ${r.id} | Harbor Desk</title><link rel="icon" href="data:,">
<style>${CSS}</style></head><body>
<header class="top"><div class="logo"><svg viewBox="0 0 40 34" aria-hidden="true"><path fill="#a9c3d4" d="M18 9 0 2v14ZM22 9l18-7v14Z"/><path fill="#c4242b" d="M15 14h10l4 20H11Z"/><path fill="#fff" d="M14 20h12l1 6H13Z"/><path fill="#24262e" d="M14 5l6-5 6 5v9H14Z"/><path fill="#ffe14d" d="M17 6h6v6h-6Z"/></svg>Harbor Desk</div>
<nav class="nav"><span class="on">My requests</span><span>Catalog</span><span>Help</span></nav>
<div class="me">${face(me.name.split(' ')[0])}<span>Signed in as <b>${esc(me.name)}</b>, ${esc(me.roles.join(', ') || 'employee')}</span></div></header>
<main class="wrap">
  <aside class="memo">
    <svg class="clip" viewBox="0 0 26 66" aria-hidden="true"><path fill="none" stroke="#24262e" stroke-width="3.5" stroke-linecap="round" d="M7 20v32a6 6 0 0 0 12 0V12a9 9 0 0 0-17 0v41"/></svg>
    <h2><label for="note">Add a note for IT</label></h2>
    <textarea id="note" placeholder="Delivery details, accessories…"></textarea>
    <p class="hint">Only IT sees this note.</p>
    <button class="send" type="button">Save note</button>
  </aside>
  <section class="env">
    <div class="about"><h1>${esc(r.item)}</h1>
    <p class="reason">${esc(r.reason)}</p></div>
    <svg class="laptop" viewBox="0 0 290 180" aria-hidden="true"><path fill="#24262e" d="M22 14Q22 0 36 0h218q14 0 14 14v166H22Z"/><path fill="#fff" d="M34 12h222v168H34Z"/><path fill="none" stroke="#24262e" stroke-width="7" d="M90 48h100v50H90Z"/><path fill="#24262e" d="M194 62h11v22h-11Z"/><path fill="#c4242b" d="M97 55h14v36H97Z"/></svg>
    <svg class="flap" viewBox="0 0 700 64" preserveAspectRatio="none" aria-hidden="true"><path fill="#d29c52" d="M0 0h700l-40 44q-6 6-14 6H54q-8 0-14-6Z"/></svg>
    <svg class="tie" viewBox="0 0 60 92" aria-hidden="true"><path fill="none" stroke="#c4242b" stroke-width="3" d="M30 22C6 30 6 62 30 70s24-40 0-48 -22 40 0 48q14 6 24 20"/><circle cx="30" cy="22" r="13" fill="#c4242b"/><circle cx="30" cy="70" r="13" fill="#c4242b"/><circle cx="30" cy="22" r="4" fill="#fff"/><circle cx="30" cy="70" r="4" fill="#fff"/></svg>
    <div class="route">
      <div class="now"><span id="status" class="pill"></span><span>Request ${r.id}</span></div>
      <ol class="steps" id="steps"></ol>
    </div>
  </section>
</main>
<script>
const STEPS = ${JSON.stringify(STEPS)};
const FACES = ${JSON.stringify(Object.fromEntries(STEPS.map((s) => [s.who, face(s.who)])))};
const ORDER = STEPS.map((s) => s.key);
let last = '';
function render(r) {
  const at = ORDER.indexOf(r.status);
  const pill = document.getElementById('status');
  const text = {submitted: 'Waiting for Morgan (manager)', approved: 'Approved · waiting for IT', shipped: 'Shipped'}[r.status];
  if (pill.textContent && pill.textContent !== text) pill.classList.add('flash');
  pill.className = 'pill ' + r.status + (pill.classList.contains('flash') ? ' flash' : '');
  pill.textContent = text;
  const steps = document.getElementById('steps');
  steps.innerHTML = '';
  STEPS.forEach((s, i) => {
    const ev = r.events.find((e) => e.step === s.key) || (i === 0 ? r.events[0] : null);
    const li = document.createElement('li');
    li.className = 'step ' + (i <= at ? 'done' : i === at + 1 ? 'next' : '');
    li.dataset.step = s.key;
    li.innerHTML = '<h3></h3><p></p>' + FACES[s.who] + (i <= at ? '<svg class="stamp" viewBox="0 0 118 66" aria-hidden="true"><rect x="3" y="3" width="112" height="60" rx="7" fill="#f3d7a8" stroke="currentColor" stroke-width="5"/><text x="59" y="29" text-anchor="middle" font-size="22" font-weight="700" fill="currentColor"></text><text x="59" y="52" text-anchor="middle" font-size="21" font-weight="700" fill="currentColor"></text></svg>' : '');
    if (i <= at && ev) { const t = li.querySelectorAll('text'); t[0].textContent = {submitted: 'Sent', approved: 'Approved', shipped: 'Shipped'}[s.key]; t[1].textContent = ev.at; }
    li.querySelector('h3').textContent = s.label;
    li.querySelector('p').textContent = i <= at ? (ev ? ev.who + ': ' + (ev.what.split(': ')[1] || ev.what) : 'Done') :
      (i === at + 1 ? 'Waiting for ' + s.who + ' (' + s.role + ')' : s.who + ' (' + s.role + ')');
    steps.appendChild(li);
  });
}
async function poll() {
  try {
    const res = await fetch('/api/requests/${r.id}', {cache: 'no-store'});
    if (res.ok) { const r = await res.json(); const k = JSON.stringify(r); if (k !== last) { last = k; render(r); } }
  } catch (e) { /* next tick */ }
  setTimeout(poll, 800);
}
render(${JSON.stringify(r)});
last = JSON.stringify(${JSON.stringify(r)});
poll();
</script>
</body></html>`;
}

const json = (res, code, body) => { res.writeHead(code, {'content-type': 'application/json', 'cache-control': 'no-store'}); res.end(JSON.stringify(body)); };
const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];
const me = (req) => sessions.get(cookie(req, 'desk_session') || '');
const body = (req) => new Promise((resolve) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => resolve(b)); });

async function exchange(code, redirect) {
  const form = new URLSearchParams({grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: CLIENT, client_secret: SECRET});
  const tok = await fetch(PROXY + '/__agnt/oidc/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: form});
  if (!tok.ok) throw new Error('token: ' + tok.status + ' ' + (await tok.text()));
  const {access_token: at} = await tok.json();
  const ui = await fetch(PROXY + '/__agnt/oidc/userinfo', {headers: {authorization: 'Bearer ' + at}});
  if (!ui.ok) throw new Error('userinfo: ' + ui.status);
  const c = await ui.json();
  return {email: c.email, name: c.name || c.email, roles: Array.isArray(c.roles) ? c.roles : []};
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  // The browser's origin for this request: the proxy, under whichever
  // loopback name it was reached by (the Host header the proxy forwards).
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const self = host && /^(127\.0\.0\.1|localhost):\d+$/.test(host) && host.endsWith(':' + new URL(PROXY).port) ? 'http://' + host : PROXY;
  try {
    if (u.pathname === '/__health') { res.writeHead(200); return res.end('ok'); }
    const font = u.pathname.match(/^\/fonts\/(zilla-slab-[47]00\.woff2)$/);
    if (font) { res.writeHead(200, {'content-type': 'font/woff2', 'cache-control': 'max-age=3600'}); return res.end(fs.readFileSync(new URL('./fonts/' + font[1], import.meta.url))); }
    if (u.pathname === '/auth/login') {
      const q = new URLSearchParams({client_id: CLIENT, redirect_uri: self + '/auth/callback', response_type: 'code',
        scope: 'openid email profile', state: u.searchParams.get('next') || '/requests/42'});
      res.writeHead(302, {location: self + '/__agnt/oidc/authorize?' + q});
      return res.end();
    }
    if (u.pathname === '/auth/callback') {
      const who = await exchange(u.searchParams.get('code') || '', self + '/auth/callback');
      const sid = 's' + (++seq) + Math.random().toString(36).slice(2);
      sessions.set(sid, who);
      const next = (u.searchParams.get('state') || '/requests/42').startsWith('/') ? u.searchParams.get('state') : '/requests/42';
      res.writeHead(302, {location: next, 'set-cookie': `desk_session=${sid}; Path=/; HttpOnly; SameSite=Lax`});
      return res.end();
    }
    const m = me(req);
    const api = u.pathname.match(/^\/api\/requests\/(\d+)(\/(approve|ship))?$/);
    if (api) {
      if (!m) return json(res, 401, {error: 'sign in'});
      const r = requests.get(Number(api[1]));
      if (!r) return json(res, 404, {error: 'no such request'});
      if (req.method === 'GET' && !api[2]) return json(res, 200, r);
      if (req.method !== 'POST') return json(res, 405, {error: 'method'});
      const b = await body(req);
      let note = '';
      try { note = (JSON.parse(b || '{}').note || '').slice(0, 120); } catch (e) { /* no note */ }
      const first = m.name.split(' ')[0];
      if (api[3] === 'approve') {
        if (!m.roles.includes('manager')) return json(res, 403, {error: 'only a manager can approve'});
        if (r.status !== 'submitted') return json(res, 409, {error: 'already ' + r.status});
        r.status = 'approved';
        r.events.push({step: 'approved', at: now(), who: first, what: 'Approved' + (note ? ': ' + note : '')});
        return json(res, 200, r);
      }
      if (!m.roles.includes('it')) return json(res, 403, {error: 'only IT can ship'});
      if (r.status !== 'approved') return json(res, 409, {error: 'not approved yet'});
      r.status = 'shipped';
      r.events.push({step: 'shipped', at: now(), who: first, what: 'Shipped' + (note ? ': ' + note : '')});
      return json(res, 200, r);
    }
    const view = u.pathname.match(/^\/requests\/(\d+)$/);
    if (u.pathname === '/' || view) {
      if (!m) { res.writeHead(302, {location: '/auth/login?next=' + encodeURIComponent(u.pathname === '/' ? '/requests/42' : u.pathname)}); return res.end(); }
      const r = requests.get(view ? Number(view[1]) : 42);
      if (!r) { res.writeHead(404); return res.end('no such request'); }
      if (u.pathname === '/') { res.writeHead(302, {location: '/requests/' + r.id}); return res.end(); }
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
      return res.end(page(m, r));
    }
    if (u.pathname === '/__reset' && req.method === 'POST') {
      const r = requests.get(42);
      r.status = 'submitted';
      r.events = r.events.slice(0, 1);
      return json(res, 200, r);
    }
    res.writeHead(404);
    res.end('not found');
  } catch (e) {
    res.writeHead(500, {'content-type': 'text/plain'});
    res.end(String(e && e.message || e));
  }
}).listen(PORT, '127.0.0.1', () => console.log('harbor desk on ' + PORT));
