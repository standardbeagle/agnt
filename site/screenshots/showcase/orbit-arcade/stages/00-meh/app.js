// Orbit Arcade lobby (v0.9). Fetches games, leaderboard and party from the API
// and renders them; the key art is drawn below, the header starfield is a
// plain canvas twinkle.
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

// ---------- key art ----------
// Six screen-print posters, one per game, drawn here as SVG: flat shapes, the
// lobby's own inks, no image files. Each scene shows the thing you do in the game.
const INK = '#160a45', SUN = '#ffc93c', CORAL = '#ff6b57', ROSE = '#ff4f8b', MINT = '#5ff0c0', SKY = '#6fc3ff', MOON = '#fff1dc';
const dots = (seed, n, w, h, fill = MOON) => {
  const r = rng(seed);
  return Array.from({length: n}, () => `<circle cx="${(r() * w).toFixed(0)}" cy="${(r() * h).toFixed(0)}" r="${(r() * 1.8 + 0.7).toFixed(1)}" fill="${fill}" opacity="${(r() * 0.6 + 0.35).toFixed(2)}"/>`).join('');
};
const moon = (x, y, r, fill, shade) => `<g transform="translate(${x} ${y})"><circle r="${r}" fill="${fill}"/>
  <path d="M${-r * 0.3} ${-r * 0.954}A${r} ${r} 0 1 0 ${r * 0.954} ${r * 0.3}A${r * 1.15} ${r * 1.15} 0 0 1 ${-r * 0.3} ${-r * 0.954}Z" fill="${shade}"/>
  <circle cx="${r * 0.35}" cy="${-r * 0.35}" r="${r * 0.2}" fill="${shade}"/><circle cx="${r * 0.05}" cy="${r * 0.1}" r="${r * 0.13}" fill="${shade}"/></g>`;
// An anti-grav racer seen from the side, nose to the right.
const racer = (x, y, s, rot, body, trim) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})">
  <path d="M-60 0H-420L-60 -9Z" fill="${trim}" opacity=".55"/><path d="M-60 2H-300L-60 10Z" fill="${MOON}" opacity=".8"/>
  <path d="M-64 -7L-108 1L-64 9Z" fill="${MOON}"/>
  <path d="M-34 -14L-66 -46H-40L6 -18Z" fill="${trim}"/>
  <path d="M-66 -12Q-20 -26 30 -20Q82 -12 104 6Q60 18 -10 18H-66Z" fill="${body}"/>
  <path d="M-66 6H100Q60 18 -10 18H-66Z" fill="${INK}" opacity=".32"/>
  <path d="M2 -20Q26 -40 52 -14Q30 -10 2 -12Z" fill="${INK}"/><path d="M14 -22Q27 -33 41 -19Q28 -18 14 -18Z" fill="${SKY}"/>
  <path d="M-30 14L-64 38H-28L22 16Z" fill="${trim}"/><rect x="-72" y="-10" width="10" height="24" rx="3" fill="${INK}"/>
  <path d="M-33 -7H-19L-27 9" fill="none" stroke="${INK}" stroke-width="4"/></g>`;

const SCENES = {
  // The ring of seven moons, the course marked out on the planet's own ring.
  halcyon: () => `<svg viewBox="0 0 1200 460">
    <defs><linearGradient id="hs" x2="0" y2="1"><stop stop-color="#1b0b5c"/><stop offset=".45" stop-color="#5a1fa8"/><stop offset=".78" stop-color="#e8408c"/><stop offset="1" stop-color="#ff9a5a"/></linearGradient>
    <clipPath id="hp"><circle cx="860" cy="236" r="176"/></clipPath></defs>
    <rect width="1200" height="460" fill="url(#hs)"/>${dots(5, 110, 1200, 260)}
    ${moon(484, 74, 13, SKY, '#3d86d8')}${moon(560, 44, 17, MOON, '#e6b9a8')}${moon(652, 34, 21, SUN, '#e8952f')}${moon(1010, 34, 21, MINT, '#2fb99a')}${moon(1078, 48, 22, MOON, '#e6b9a8')}${moon(1150, 82, 26, ROSE, '#b92a76')}
    <g transform="rotate(-13 860 236)"><path d="M480 236A380 84 0 0 1 1240 236" fill="none" stroke="#ffd9a0" stroke-width="50" opacity=".55"/><path d="M480 236A380 84 0 0 1 1240 236" fill="none" stroke="${INK}" stroke-width="3" stroke-dasharray="26 18" opacity=".5"/></g>
    <g clip-path="url(#hp)"><rect x="680" y="50" width="360" height="380" fill="#ff8a4c"/>
      <g transform="rotate(-13 860 236)"><rect x="640" y="30" width="440" height="62" fill="#ffd27d"/><rect x="640" y="92" width="440" height="30" fill="#ff6b57"/><rect x="640" y="150" width="440" height="22" fill="#ffe3b0"/>
      <rect x="640" y="196" width="440" height="58" fill="#e84a6f"/><rect x="640" y="254" width="440" height="16" fill="#ffd27d"/><rect x="640" y="306" width="440" height="36" fill="#d43a78"/><rect x="640" y="342" width="440" height="100" fill="#a52a86"/>
      <ellipse cx="930" cy="222" rx="46" ry="19" fill="#ffd27d"/><ellipse cx="930" cy="222" rx="29" ry="10" fill="#ff8a4c"/></g>
      <path d="M800 40A215 215 0 0 0 930 432H640V40Z" fill="${INK}" opacity=".34"/></g>
    <g transform="rotate(-13 860 236)" fill="none"><path d="M480 236A380 84 0 0 0 1240 236" stroke="#ffe3b0" stroke-width="54"/><path d="M480 236A380 84 0 0 0 1240 236" stroke="${CORAL}" stroke-width="54" stroke-dasharray="3 47"/>
      <path d="M480 236A380 84 0 0 0 1240 236" stroke="${INK}" stroke-width="4" stroke-dasharray="30 20"/></g>
    ${racer(1010, 262, 0.62, -20, SKY, MINT)}${racer(1128, 196, 0.42, -28, MOON, ROSE)}
    ${racer(800, 346, 1.18, -9, SUN, CORAL)}
    <path d="M0 460V420L90 398L150 412L260 380L330 404L470 392L560 428L700 418L800 440L960 424L1080 442L1200 418V460Z" fill="${INK}"/></svg>`,

  // A small light, a wall, and the shadow that opens the way.
  moth: () => `<svg viewBox="0 0 480 220">
    <rect width="480" height="220" fill="#3a1430"/><path d="M96 178L150 0H480V186Z" fill="#ff9d3d"/><path d="M96 178L228 0H444L480 60V186Z" fill="${SUN}"/>
    <g fill="#5b1a34"><path d="M300 92C262 18 190 6 178 34C168 60 214 104 262 104C226 112 214 150 236 160C262 170 290 138 300 112C310 138 338 170 364 160C386 150 374 112 338 104C386 104 432 60 422 34C410 6 338 18 300 92Z"/>
    <path d="M296 84Q286 54 268 48M304 84Q314 54 332 48" fill="none" stroke="#5b1a34" stroke-width="4" stroke-linecap="round"/><ellipse cx="300" cy="106" rx="8" ry="30"/></g>
    <g fill="${SUN}"><circle cx="222" cy="52" r="11"/><circle cx="378" cy="52" r="11"/></g>
    <path d="M0 220V170Q90 176 190 180T480 186V220Z" fill="#1d0a2e"/>
    <circle cx="112" cy="146" r="42" fill="${MOON}" opacity=".28"/><circle cx="112" cy="146" r="24" fill="${MOON}" opacity=".5"/>
    <g fill="#1d0a2e"><path d="M52 180L58 130Q62 112 74 112Q86 112 90 130L92 180Z"/><circle cx="74" cy="100" r="14"/><path d="M60 98L74 74L90 98Z"/><path d="M84 126L112 122V130L86 136Z"/></g><path d="M66 112H86L94 120H64Z" fill="${CORAL}"/>
    <path d="M103 134H121L124 160H100Z" fill="${MOON}"/><path d="M103 134L112 124L121 134ZM100 160H124V165H100Z" fill="${CORAL}"/></svg>`,

  // A pinball table grown out of a reef.
  reef: () => `<svg viewBox="0 0 480 220">
    <rect width="480" height="220" fill="#0c6fb8"/><path d="M0 0H480V70Q360 104 240 74T0 84Z" fill="#23a0dc"/><path d="M60 0L20 220H110L130 0ZM250 0L240 220H350L320 0Z" fill="#fff" opacity=".1"/>
    <path d="M40 34L176 128L262 52L364 118L432 40" fill="none" stroke="${MOON}" stroke-width="5" stroke-dasharray="1 13" stroke-linecap="round"/>
    ${[[176, 142, 30, ROSE], [262, 42, 26, CORAL], [364, 130, 32, SUN]].map(([x, y, r, c]) => `<path d="M${x - r * 0.4} ${y}V230H${x + r * 0.4}V${y}Z" fill="#08477f"/><circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><circle cx="${x}" cy="${y}" r="${r * 0.68}" fill="${MOON}"/><circle cx="${x}" cy="${y}" r="${r * 0.4}" fill="${c}"/>`).join('')}
    <circle cx="434" cy="38" r="17" fill="#dfe9f5"/><circle cx="428" cy="32" r="6" fill="#fff"/>
    <path d="M-10 118Q26 84 58 112T118 108" fill="none" stroke="${MINT}" stroke-width="18" stroke-linecap="round"/><circle cx="116" cy="105" r="3.5" fill="${INK}"/><path d="M-4 104Q26 74 56 102" fill="none" stroke="#24b58d" stroke-width="5"/>
    <path d="M0 220V160Q18 130 30 166Q38 118 58 158Q70 134 82 176L96 220ZM480 220V150Q462 120 450 160Q436 128 424 172L404 220Z" fill="${ROSE}"/><path d="M0 220V190Q40 170 60 220ZM480 220V186Q440 176 428 220Z" fill="#b1246e"/>
    <g fill="${SUN}"><path d="M148 196Q152 184 166 190L226 212Q230 220 220 220H158Q146 212 148 196Z"/><path d="M332 196Q328 184 314 190L254 212Q250 220 260 220H322Q334 212 332 196Z"/></g><g fill="${INK}"><circle cx="163" cy="202" r="5"/><circle cx="317" cy="202" r="5"/></g></svg>`,

  // Two champions strung from the same loom; one thread is already cut.
  spindle: () => {
    const knight = (x, flip, a, b) => `<g transform="translate(${x} 0) scale(${flip} 1)">
      <path d="M-46 220V150Q-42 116 -4 112Q34 116 38 150V220Z" fill="${a}"/><path d="M-46 164H38M-45 182H38M-46 200H38" stroke="${b}" stroke-width="7"/>
      <path d="M-34 112V72Q-32 38 0 34Q32 38 34 70L40 90L30 94V112Z" fill="${MOON}"/><path d="M4 74H40L34 86H4Z" fill="${INK}"/><path d="M-34 96H30V112H-34Z" fill="${b}"/>
      <path d="M-6 36Q-40 -4 -72 22Q-56 26 -58 40Q-40 38 -24 48Z" fill="${a}"/>
      <path d="M66 60L72 206" stroke="${SUN}" stroke-width="7" stroke-linecap="round"/><path d="M58 104Q68 88 78 104V134Q68 150 60 134Z" fill="${b}"/><path d="M66 22L74 62H58Z" fill="${MOON}"/></g>`;
    return `<svg viewBox="0 0 480 220"><rect width="480" height="220" fill="#2f1b86"/>
      ${Array.from({length: 25}, (_, i) => `<path d="M${i * 20} 0V220" stroke="${i % 2 ? '#4a33b8' : '#3d27a2'}" stroke-width="8"/>`).join('')}
      <path d="M0 0H480V16H0Z" fill="#8a4a2a"/><path d="M0 16H480V21H0Z" fill="#5f2f22"/>
      ${[186, 206, 226, 254, 274, 294].map((x, i) => `<path d="M${x} 20V${i === 3 ? 74 : 220}" stroke="${i < 3 ? CORAL : MINT}" stroke-width="5"/>`).join('')}
      <path d="M254 74q8 12 -2 20t6 18M254 220V164q-10 -8 0 -18t-4 -16" fill="none" stroke="${MINT}" stroke-width="5" stroke-linecap="round"/>
      ${knight(104, 1, CORAL, '#c22f5c')}${knight(376, -1, MINT, '#1f9c8c')}</svg>`;
  },

  // The scooter, the parcels, and the belt that is trying to have them.
  courier: () => `<svg viewBox="0 0 480 220">
    <rect width="480" height="220" fill="#0f5b62"/><circle cx="420" cy="30" r="96" fill="#187a78"/>${dots(11, 46, 480, 200)}
    <path d="M210 128L-20 60V176Z" fill="${SUN}"/><path d="M210 128L-20 88V158Z" fill="${CORAL}"/><path d="M210 130L60 116V142Z" fill="${MOON}"/>
    <g transform="translate(250 132) rotate(-8)"><path d="M-62 -6H30L46 -58H58L52 8Q36 24 -40 24Q-64 20 -62 -6Z" fill="${ROSE}"/><path d="M-60 8H52Q36 24 -40 24Q-58 20 -60 8Z" fill="#b1246e"/>
      <ellipse cx="-34" cy="32" rx="28" ry="9" fill="${INK}"/><ellipse cx="42" cy="32" rx="24" ry="9" fill="${INK}"/><ellipse cx="-34" cy="32" rx="17" ry="4" fill="${MINT}"/><ellipse cx="42" cy="32" rx="14" ry="4" fill="${MINT}"/>
      <path d="M44 -58H72" stroke="${INK}" stroke-width="7" stroke-linecap="round"/><path d="M-14 -8L-6 -52Q6 -62 18 -50L60 -48V-40L20 -36L16 -8Z" fill="${SKY}"/>
      <circle cx="8" cy="-74" r="21" fill="${MOON}"/><path d="M6 -86Q26 -88 28 -72Q22 -62 6 -64Z" fill="${INK}"/><path d="M-10 -54L-46 -66L-38 -50Z" fill="${SUN}"/>
      <path d="M-66 -40H-18V-6H-66Z" fill="#e8a34d"/><path d="M-60 -70H-24V-40H-60Z" fill="#ffcf86"/><path d="M-54 -90H-32V-70H-54Z" fill="#e8a34d"/><path d="M-46 -40H-38V-6H-46ZM-46 -70H-38V-40H-46Z" fill="${CORAL}"/></g>
    <g fill="#7a5a86"><path d="M372 168L402 146L440 154L452 184L426 206L386 200Z"/><path d="M36 26L62 14L84 28L78 48L48 52Z"/></g><g fill="#a07cab"><path d="M372 168L402 146L440 154L410 172Z"/><path d="M36 26L62 14L84 28L58 34Z"/></g>
    <g transform="translate(404 146)"><path d="M-3 0V-30H3V0Z" fill="${INK}"/><path d="M-20 -30V-46Q-18 -56 -8 -56H20V-30Z" fill="${MOON}"/><path d="M12 -56V-74H28V-64H16V-56Z" fill="${CORAL}"/><path d="M-14 -44H0" stroke="${INK}" stroke-width="4"/></g></svg>`,

  // The hill hears every note: one lantern for each one you hit.
  choir: () => {
    const lamp = (x, y, s, c) => `<g transform="translate(${x} ${y}) scale(${s})"><circle r="25" fill="${c}" opacity=".3"/><path d="M-9 -12H9L12 10H-12Z" fill="${c}"/><path d="M-6 -12L0 -20L6 -12ZM-12 10H12V14H-12Z" fill="${INK}"/><path d="M0 14V34" stroke="${INK}" stroke-width="3"/></g>`;
    const singer = (x, y, s, c) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-17 46Q-20 8 0 8Q20 8 17 46Z" fill="${c}"/><circle r="16" fill="${MOON}"/><path d="M-16 -2Q-14 -30 4 -32Q-2 -22 8 -18Q18 -12 16 0Q6 -10 -16 -2Z" fill="${c}"/><ellipse cy="7" rx="4.5" ry="6" fill="${INK}"/><path d="M-9 0h5M4 0h5" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/></g>`;
    return `<svg viewBox="0 0 480 220"><rect width="480" height="220" fill="#7a1450"/><path d="M0 0H480V120Q240 40 0 130Z" fill="#a31d57"/>
      <circle cx="372" cy="60" r="40" fill="${SUN}"/><circle cx="388" cy="50" r="36" fill="#a31d57"/>
      <path d="M0 220V148Q130 60 262 104T480 120V220Z" fill="#4a0f4e"/><path d="M0 220V190Q180 130 480 176V220Z" fill="#2a0a3e"/>
      ${lamp(56, 106, 0.8, SUN)}${lamp(118, 74, 0.9, CORAL)}${lamp(186, 66, 1, SUN)}${lamp(256, 78, 0.95, MOON)}${lamp(330, 96, 0.9, SUN)}${lamp(400, 98, 0.8, CORAL)}${lamp(452, 94, 0.7, SUN)}
      ${singer(120, 164, 1.05, CORAL)}${singer(178, 158, 1.15, SUN)}${singer(240, 156, 1.25, ROSE)}${singer(304, 158, 1.15, MINT)}${singer(362, 164, 1.05, SKY)}
      <g fill="${SUN}"><path d="M62 40a7 5 -20 1 0 8 5V20l14 -4v-7l-18 6v20Z"/><path d="M286 40a7 5 -20 1 0 8 5V16h-5v18Z"/></g></svg>`;
  },
};
const art = (g) => {
  const svg = (SCENES[g.id] || SCENES.halcyon)().replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  return `<div class="art"><img alt="" src="data:image/svg+xml,${encodeURIComponent(svg)}"></div>`;
};

// Player badges: the emblem each of them picked, on their own colour.
const EMBLEMS = {
  you: `<path d="M8 21V17Q8 8 16 8T24 17V21Z" fill="${MOON}"/><path d="M12 15H25V20H12Z" fill="${INK}"/>`,
  Quill: `<path d="M9 25Q9 11 24 6Q25 18 14 21Z" fill="${INK}"/><path d="M8 27L20 11" stroke="${MOON}" stroke-width="1.8"/>`,
  MarbleFox: `<path d="M6 8L13 12H19L26 8V17L16 26L6 17Z" fill="${INK}"/><path d="M6 17L16 26L26 17L20 18L16 22L12 18Z" fill="${MOON}"/>`,
  orbitkid: `<circle cx="16" cy="16" r="6" fill="${INK}"/><ellipse cx="16" cy="16" rx="13" ry="4.5" transform="rotate(-24 16 16)" fill="none" stroke="${INK}" stroke-width="2.4"/>`,
};
const BADGE = {you: SKY, Quill: SUN, MarbleFox: ROSE, orbitkid: MINT};
const badge = (name) => `<svg viewBox="0 0 32 32" aria-hidden="true">${EMBLEMS[name] || EMBLEMS.orbitkid}</svg>`;

async function games() {
  const list = await (await fetch('/api/games')).json();
  const hero = list[0];
  $('#hero-art').innerHTML = art(hero);
  $('#hero-event').textContent = hero.event;
  $('.avatar').innerHTML = badge('you');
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
    <li><span class="dot" style="background:${BADGE[m.name] || SKY}">${badge(m.name)}</span>${esc(m.name)}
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
