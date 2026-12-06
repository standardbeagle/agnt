// Orbit Arcade lobby (v1.0). Games with procedural key art, a ticker-style
// leaderboard (FLIP reorder + count-up), a live feed strip and the party rail.
import {scene} from './art.js';

const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const fmt = (n) => Math.round(n).toLocaleString('en-US');
// The brand's five accents; people and games are assigned one by a stable hash.
const ACCENTS = ['#d4ff3a', '#ff6b2c', '#ff2e88', '#ffc23d', '#fff4e8'];
const hashOf = (name) => [...name].reduce((a, c) => (a * 33 + c.charCodeAt(0)) % 9973, 11);
const accentOf = (name) => ACCENTS[hashOf(name) % ACCENTS.length];
const pfp = (name) => `background:${accentOf(name)}`;
const img = (svg, alt = '') => `<img alt="${alt}" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}">`;
const PLAY = '<svg viewBox="0 0 16 16"><path d="M3 1.5v13l11-6.5z" fill="currentColor"/></svg>';

let gameNames = {};

async function games() {
  const list = await (await fetch('/api/games')).json();
  gameNames = Object.fromEntries(list.map((g) => [g.id, g.title]));
  const hero = list[0];
  $('#hero-art').innerHTML = img(scene(hero, 1400, 560));
  $('#hero-event').textContent = 'The Moonrise Cup is live. Round 3 starts in 04:00.';
  $('#hero-blurb').textContent = hero.blurb;
  $('#hero-online').innerHTML = `<b>${fmt(hero.online)}</b> racing now`;
  $('#game-grid').innerHTML = list.slice(1).map((g) => `
    <article class="card" style="--accent:${ACCENTS[(list.indexOf(g) + 1) % ACCENTS.length]}" tabindex="0" aria-label="${esc(g.title)}">
      <div class="card-art">${img(scene(g, 600, 340))}</div>
      <div class="card-body">
        <div class="card-title"><div><h3>${esc(g.title)}</h3><div class="genre">${esc(g.genre)}</div></div>
          <button class="play" aria-label="Play ${esc(g.title)}">${PLAY}</button></div>
        <p class="blurb">${esc(g.blurb)}</p>
        <div class="meta"><span>${esc(g.players)} players</span><span><b>${fmt(g.online)}</b> online</span></div>
      </div>
    </article>`).join('');
}

// ---- leaderboard: rows keyed by player; reorder with FLIP, scores count up.
let tick = 0;
const shown = new Map();
function countUp(el, from, to) {
  if (reduced || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 900;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
async function board() {
  const rows = await (await fetch('/api/leaderboard?tick=' + tick)).json();
  const list = $('#board-list');
  const before = new Map([...list.children].map((li) => [li.dataset.name, li.getBoundingClientRect().top]));
  const frag = document.createDocumentFragment();
  for (const r of rows) {
    let li = list.querySelector(`[data-name="${CSS.escape(r.name)}"]`);
    if (!li) {
      li = document.createElement('li');
      li.className = 'row';
      li.dataset.name = r.name;
      li.innerHTML = `<span class="rank"></span><span class="pfp" style="${pfp(r.name)}">${esc(r.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase())}</span>
        <span class="who"><b>${esc(r.name)}</b><span></span></span><span class="delta"></span><span class="score"></span>`;
    }
    li.querySelector('.rank').textContent = r.rank;
    li.querySelector('.who span').textContent = `${gameNames[r.game] || r.game} · ${r.region} · ${r.streak} win streak`;
    const d = li.querySelector('.delta');
    d.className = 'delta ' + (r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : 'flat');
    d.textContent = r.delta > 0 ? `▲ ${r.delta}` : r.delta < 0 ? `▼ ${-r.delta}` : '•';
    const prev = shown.get(r.name);
    countUp(li.querySelector('.score'), prev ?? r.score, r.score);
    if (prev !== undefined && prev !== r.score && !reduced) { li.classList.remove('bump'); void li.offsetWidth; li.classList.add('bump'); }
    shown.set(r.name, r.score);
    frag.appendChild(li);
  }
  list.appendChild(frag);
  if (!reduced) {
    for (const li of list.children) {
      const was = before.get(li.dataset.name);
      if (was === undefined) continue;
      const dy = was - li.getBoundingClientRect().top;
      if (dy) li.animate([{transform: `translateY(${dy}px)`}, {transform: 'none'}], {duration: 600, easing: 'cubic-bezier(.2,.9,.25,1.1)'});
    }
  }
  ticker(rows);
}

let feedTimer = 0;
function ticker(rows) {
  const items = [
    `<span><b>${esc(rows[0].name)}</b> holds <span class="hot">#1</span> on ${esc(gameNames[rows[0].game])} · <em>${fmt(rows[0].score)}</em></span>`,
    `<span>Moonrise Cup round 3 starts in <em>04:00</em></span>`,
    `<span><b>byteBadger</b> chained a <span class="hot">x12 drift</span> through moon five</span>`,
    `<span><b>Quill</b> and <b>MarbleFox</b> cleared Lantern Hollow in <em>3:41</em></span>`,
    `<span>New in Ricochet Reef: <b>the Eel Gate</b></span>`,
    `<span><b>tidal_tam</b> hit <span class="hot">2,000 notes</span> without a miss</span>`,
    `<span>Spindle Knights season ends in <em>6 days</em></span>`,
  ];
  // One headline at a time, flipped in place every 3.5s (fixed order).
  let i = 0;
  const show = () => {
    const el = $('#feed');
    el.innerHTML = items[i % items.length];
    $('#feed-count').textContent = `${(i % items.length) + 1}/${items.length}`;
    if (!reduced) { el.classList.remove('flip'); void el.offsetWidth; el.classList.add('flip'); }
    i++;
  };
  if (!feedTimer) { show(); if (!reduced) feedTimer = setInterval(show, 3500); }
}

// ---- party rail
async function party() {
  const p = await (await fetch('/api/party')).json();
  $('#party-code').textContent = p.code;
  const ready = p.members.filter((m) => m.status === 'ready').length;
  $('#ready-count').textContent = `${p.name} · ${ready}/${p.capacity} ready`;
  $('#ready-pips').innerHTML = p.members.map((m) => `<i class="${m.status === 'ready' ? 'on' : ''}"></i>`).join('');
  $('#members').innerHTML = p.members.map((m) => `
    <li class="${m.status}"><span class="dot" style="${pfp(m.name)}">${esc(m.name.slice(0, 2).toUpperCase())}</span>${esc(m.name)}
    <span class="status ${m.status}">${m.status}</span></li>`).join('');
  const chat = $('#chat');
  chat.innerHTML = p.chat.map((c, i) => `<div class="msg" style="animation-delay:${reduced ? 0 : 0.15 * i}s"><b style="color:${accentOf(c.from)}">${esc(c.from)}</b>${esc(c.text)}</div>`).join('');
  chat.scrollTop = chat.scrollHeight;
}

function say(html, cls = 'msg mine') {
  const chat = $('#chat');
  chat.insertAdjacentHTML('beforeend', `<div class="${cls}">${html}</div>`);
  chat.scrollTop = chat.scrollHeight;
}
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#chat-input').value.trim();
  if (!v) return;
  say(`<b>you</b>${esc(v)}`);
  $('#chat-input').value = '';
});
$('#reactions').addEventListener('click', (e) => {
  if (e.target.tagName === 'BUTTON') say(esc(e.target.textContent), 'msg react');
});
$('#join').addEventListener('click', () => {
  const b = $('#join');
  b.classList.add('joined');
  b.querySelector('span').textContent = 'In lobby';
});

await games();
await Promise.all([board(), party()]);
if (!reduced) setInterval(() => { tick++; board(); }, 4000);
document.dispatchEvent(new CustomEvent('lobby:ready'));
