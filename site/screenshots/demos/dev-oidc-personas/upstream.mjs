// Upstream for the persona-handoff film: "Harbor Desk", an equipment request
// flow the coding assistant has just built. Three people take part: Riley
// (employee) asks for a laptop, Morgan (manager) approves it, Sam (IT) ships
// it. The app signs in through agnt's dev OIDC issuer on the dev proxy
// (authorization code flow, confidential client "desk-web", userinfo for the
// person and their roles) and keeps its own cookie session, as a real app
// would. The request page polls its request every second, so another
// person's step shows up live. Everything is invented; state is in memory.
// Loopback only.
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

const CSS = `:root { --bg:#f4f6f8; --ink:#14202b; --mut:#5d6b78; --card:#fff; --line:#dde3e9; --acc:#1d5fd1; --ok:#1f7a4d; --wait:#b7791f; }
* { margin:0; box-sizing:border-box; }
body { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); }
.top { display:flex; align-items:center; justify-content:space-between; padding:14px 140px 14px 36px; background:#0f2a44; color:#fff; }
.logo { display:flex; align-items:center; gap:10px; font-weight:700; font-size:18px; }
.mark { width:28px; height:28px; border-radius:8px; background:#3d8bfd; display:grid; place-items:center; font-size:14px; }
.nav { display:flex; gap:22px; font-size:14px; color:#c7d6e6; }
.me { font-size:14px; color:#c7d6e6; } .me b { color:#fff; }
.wrap { max-width:1120px; margin:0 auto; padding:28px 36px 40px; display:grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap:24px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:22px; }
.crumb { color:var(--mut); font-size:13px; margin-bottom:6px; }
h1 { font-size:26px; letter-spacing:-.2px; }
.reason { color:var(--mut); margin:8px 0 18px; font-size:15px; line-height:1.45; }
.pill { display:inline-block; border-radius:999px; padding:5px 12px; font-size:13px; font-weight:600; }
.pill.submitted { background:#fdf1dc; color:var(--wait); } .pill.approved { background:#e3f1ff; color:var(--acc); } .pill.shipped { background:#e2f4ea; color:var(--ok); }
.steps { list-style:none; padding:0; margin-top:18px; display:grid; gap:12px; }
.step { display:flex; gap:14px; align-items:flex-start; padding:12px 14px; border:1px solid var(--line); border-radius:12px; }
.dot { width:28px; height:28px; border-radius:50%; flex:none; display:grid; place-items:center; font-weight:700; font-size:14px; background:#eef1f4; color:var(--mut); }
.step.done .dot { background:var(--ok); color:#fff; } .step.next .dot { background:#fdf1dc; color:var(--wait); }
.step.done { border-color:#bfe3cf; background:#f6fbf8; } .step.next { border-color:#f0d9ae; }
.step h3 { font-size:15px; } .step p { color:var(--mut); font-size:13px; margin-top:3px; }
h2 { font-size:17px; margin-bottom:10px; }
textarea { width:100%; min-height:140px; border:1px solid var(--line); border-radius:10px; padding:12px; font:inherit; font-size:15px; resize:vertical; }
.hint { color:var(--mut); font-size:13px; margin:8px 0 14px; }
.send { background:var(--acc); color:#fff; border:0; border-radius:10px; padding:10px 16px; font:inherit; font-weight:600; cursor:pointer; }
.log { list-style:none; padding:0; margin-top:18px; display:grid; gap:8px; font-size:13px; color:var(--mut); }
.log b { color:var(--ink); font-weight:600; }
.flash { animation: flash 1.6s ease-out; }
@keyframes flash { 0% { background:#fff6c9; } 100% { background:transparent; } }
`;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

function page(me, r) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Request #${r.id} · Harbor Desk</title>
<style>${CSS}</style></head><body>
<header class="top"><div class="logo"><span class="mark">H</span>Harbor Desk</div>
<nav class="nav"><span>My requests</span><span>Catalog</span><span>Help</span></nav>
<div class="me">Signed in as <b>${esc(me.name)}</b> · ${esc(me.roles.join(', ') || 'employee')}</div></header>
<main class="wrap">
  <aside class="card">
    <h2>Add a note for IT</h2>
    <textarea id="note" placeholder="Delivery details, accessories…"></textarea>
    <p class="hint">Only IT sees this note.</p>
    <button class="send" type="button">Save note</button>
  </aside>
  <section class="card">
    <div class="crumb">My requests › #${r.id}</div>
    <h1>${esc(r.item)}</h1>
    <p class="reason">${esc(r.reason)}</p>
    <span id="status" class="pill"></span>
    <ol class="steps" id="steps"></ol>
    <ul class="log" id="log"></ul>
  </section>
</main>
<script>
const STEPS = ${JSON.stringify(STEPS)};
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
    li.innerHTML = '<span class="dot">' + (i <= at ? '✓' : i + 1) + '</span><div><h3></h3><p></p></div>';
    li.querySelector('h3').textContent = s.label;
    li.querySelector('p').textContent = i <= at ? (ev ? ev.what + ' · ' + ev.who + ' · ' + ev.at : 'Done') :
      (i === at + 1 ? 'Waiting for ' + s.who + ' (' + s.role + ')' : s.who + ' (' + s.role + ')');
    steps.appendChild(li);
  });
  const log = document.getElementById('log');
  log.innerHTML = '';
  r.events.slice().reverse().forEach((e) => {
    const li = document.createElement('li');
    li.innerHTML = '<b></b> <span></span>';
    li.querySelector('b').textContent = e.at + ' ' + e.who;
    li.querySelector('span').textContent = e.what;
    log.appendChild(li);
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
