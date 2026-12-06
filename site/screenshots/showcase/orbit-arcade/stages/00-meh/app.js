// Orbit Arcade lobby (v0.9). Fetches games, leaderboard and party from the API
// and renders them; the header starfield is a plain canvas twinkle.
const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const fmt = (n) => n.toLocaleString('en-US');

// Seeded PRNG so the starfield is identical every load.
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function starfield() {
  const c = $('#stars');
  const ctx = c.getContext('2d');
  const r = rng(7);
  const stars = Array.from({length: 90}, () => ({x: r(), y: r(), s: r() * 1.4 + 0.3, p: r() * 6.28}));
  const draw = (t) => {
    c.width = c.clientWidth; c.height = c.clientHeight;
    ctx.fillStyle = '#fff';
    for (const s of stars) {
      ctx.globalAlpha = 0.35 + 0.35 * Math.sin(s.p + t / 900);
      ctx.fillRect(s.x * c.width, s.y * c.height, s.s, s.s);
    }
    if (!reduced) requestAnimationFrame(draw);
  };
  draw(0);
}

// Flat placeholder art until the key art lands: a colour block with the initial.
const art = (g) => `<div class="art" style="background:hsl(${g.hue} 45% 52%)">${esc(g.title[0])}</div>`;

async function games() {
  const list = await (await fetch('/api/games')).json();
  const hero = list[0];
  $('#hero-art').innerHTML = art(hero);
  $('#hero-event').textContent = hero.event;
  $('#hero-blurb').textContent = hero.blurb;
  $('#hero-online').textContent = `${fmt(hero.online)} racing now`;
  $('#game-grid').innerHTML = list.slice(1).map((g) => `
    <article class="card">
      <div class="card-art">${art(g)}</div>
      <div class="card-body">
        <h3>${esc(g.title)}</h3>
        <div class="genre">${esc(g.genre)}</div>
        <p class="blurb">${esc(g.blurb)}</p>
        <div class="meta"><span>${esc(g.players)} players</span><span>${fmt(g.online)} online</span></div>
      </div>
    </article>`).join('');
  return list;
}

let tick = 0;
let gameNames = {};
async function board() {
  const rows = await (await fetch('/api/leaderboard?tick=' + tick)).json();
  $('#board-table tbody').innerHTML = rows.map((r) => `
    <tr class="${r.delta > 0 ? 'up' : ''}"><td>${r.rank}</td><td>${esc(r.name)}</td><td>${r.region}</td>
    <td>${esc(gameNames[r.game] || r.game)}</td><td>${r.streak} wins</td><td>${fmt(r.score)}</td></tr>`).join('');
}

async function party() {
  const p = await (await fetch('/api/party')).json();
  $('#party-code').textContent = 'Invite ' + p.code;
  const ready = p.members.filter((m) => m.status === 'ready').length;
  $('#ready-count').textContent = `${p.name}: ${ready}/${p.capacity} ready`;
  $('#members').innerHTML = p.members.map((m) => `
    <li><span class="dot" style="background:hsl(${m.hue} 45% 50%)">${esc(m.name.slice(0, 2).toUpperCase())}</span>${esc(m.name)}
    <span class="status ${m.status}">${m.status}</span></li>`).join('');
  $('#chat').innerHTML = p.chat.map((c) => `<p><b>${esc(c.from)}</b> ${esc(c.text)}</p>`).join('');
}

$('#join').addEventListener('click', () => { $('#join').textContent = 'Joining...'; });
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#chat-input').value.trim();
  if (!v) return;
  $('#chat').insertAdjacentHTML('beforeend', `<p><b>you</b> ${esc(v)}</p>`);
  $('#chat-input').value = '';
});

starfield();
const list = await games();
gameNames = Object.fromEntries(list.map((g) => [g.id, g.title]));
await Promise.all([board(), party()]);
if (!reduced) setInterval(() => { tick++; board(); }, 4000);
