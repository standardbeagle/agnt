// Orbit Arcade effects: the deep-space backdrop, parallax card tilt and button
// ripples. Seeded and frame-budgeted; with prefers-reduced-motion the backdrop
// renders one still frame and nothing tilts.
import {rng} from './art.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- backdrop
const canvas = document.getElementById('space');
const ctx = canvas.getContext('2d');
const r = rng(2026);
const LAYERS = [
  {n: 260, speed: 0.006, size: 0.9, alpha: 0.55, par: 6},
  {n: 120, speed: 0.014, size: 1.5, alpha: 0.8, par: 14},
  {n: 40, speed: 0.03, size: 2.2, alpha: 1, par: 28},
].map((L) => ({...L, stars: Array.from({length: L.n}, () => ({x: r(), y: r(), tw: r() * 6.28, hue: r() < 0.18 ? (r() < 0.5 ? 75 : 330) : 0}))}));
const BLOBS = [
  {x: 0.12, y: 0.18, rad: 0.55, c: [150, 30, 110], a: 0.5},
  {x: 0.86, y: 0.12, rad: 0.45, c: [255, 107, 44], a: 0.30},
  {x: 0.6, y: 0.78, rad: 0.6, c: [255, 46, 136], a: 0.22},
  {x: 0.22, y: 0.92, rad: 0.4, c: [90, 209, 255], a: 0.10},
  {x: 0.95, y: 0.6, rad: 0.35, c: [200, 255, 58], a: 0.08},
];
let W = 0, H = 0, dpr = 1, nebula = null;
const mouse = {x: 0, y: 0, tx: 0, ty: 0};

function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  // Pre-render the nebula once per size: soft blobs plus a fine grain of dust.
  nebula = document.createElement('canvas');
  nebula.width = Math.ceil(W / 2); nebula.height = Math.ceil(H / 2);
  const n = nebula.getContext('2d');
  n.fillStyle = '#06041a'; n.fillRect(0, 0, nebula.width, nebula.height);
  n.globalCompositeOperation = 'lighter';
  const m = Math.max(nebula.width, nebula.height);
  for (const b of BLOBS) {
    const g = n.createRadialGradient(b.x * nebula.width, b.y * nebula.height, 0, b.x * nebula.width, b.y * nebula.height, b.rad * m);
    g.addColorStop(0, `rgba(${b.c},${b.a})`); g.addColorStop(0.5, `rgba(${b.c},${b.a * 0.35})`); g.addColorStop(1, `rgba(${b.c},0)`);
    n.fillStyle = g; n.fillRect(0, 0, nebula.width, nebula.height);
  }
  const dr = rng(99);
  for (let i = 0; i < 1600; i++) {
    n.fillStyle = `rgba(200,190,255,${dr() * 0.08})`;
    n.fillRect(dr() * nebula.width, dr() * nebula.height, 1, 1);
  }
}

// Shooting stars on a fixed schedule (seconds), so every take is the same.
const METEORS = [2.2, 7.5, 11.8, 16.4, 21.0, 27.3];
function frame(ms) {
  const t = ms / 1000;
  mouse.x += (mouse.tx - mouse.x) * 0.05; mouse.y += (mouse.ty - mouse.y) * 0.05;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(nebula, -12 - mouse.x * 4, -12 - mouse.y * 4, W + 24, H + 24);
  for (const L of LAYERS) {
    for (const s of L.stars) {
      const x = ((s.x + t * L.speed * 0.2) % 1) * W - mouse.x * L.par;
      const y = s.y * H - mouse.y * L.par;
      const a = L.alpha * (0.6 + 0.4 * Math.sin(s.tw + t * 1.7));
      ctx.fillStyle = s.hue ? `hsla(${s.hue},100%,75%,${a})` : `rgba(255,255,255,${a})`;
      ctx.fillRect(x, y, L.size, L.size);
    }
  }
  for (const m0 of METEORS) {
    const k = ((t % 30) - m0) / 0.9;
    if (k < 0 || k > 1) continue;
    const sx = W * (0.2 + (m0 * 0.137) % 0.6), sy = H * 0.08;
    const x = sx + k * 420, y = sy + k * 160;
    const g = ctx.createLinearGradient(x - 160, y - 60, x, y);
    g.addColorStop(0, 'rgba(212,255,58,0)'); g.addColorStop(1, `rgba(255,255,255,${1 - k})`);
    ctx.strokeStyle = g; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - 160, y - 60); ctx.lineTo(x, y); ctx.stroke();
  }
  if (!reduced) requestAnimationFrame(frame);
}
resize();
addEventListener('resize', resize);
addEventListener('pointermove', (e) => { mouse.tx = e.clientX / W - 0.5; mouse.ty = e.clientY / H - 0.5; }, {passive: true});
requestAnimationFrame(frame);

// ---------------------------------------------------------------- tilt
if (!reduced && matchMedia('(hover: hover)').matches) {
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest && e.target.closest('.card');
    document.querySelectorAll('.card.tilting').forEach((c) => {
      if (c !== card) { c.classList.remove('tilting'); c.style.setProperty('--rx', '0deg'); c.style.setProperty('--ry', '0deg'); }
    });
    if (!card) return;
    const b = card.getBoundingClientRect();
    const px = (e.clientX - b.left) / b.width, py = (e.clientY - b.top) / b.height;
    card.classList.add('tilting');
    card.style.setProperty('--ry', `${(px - 0.5) * 16}deg`);
    card.style.setProperty('--rx', `${(0.5 - py) * 12}deg`);
    card.style.setProperty('--gx', `${px * 100}%`);
    card.style.setProperty('--gy', `${py * 100}%`);
  }, {passive: true});
}

// ---------------------------------------------------------------- ripples
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest && e.target.closest('.btn, .play, .reactions button');
  if (!b || reduced) return;
  const rect = b.getBoundingClientRect(), d = Math.max(rect.width, rect.height);
  const s = document.createElement('span');
  s.className = 'ripple';
  s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - rect.left - d / 2}px;top:${e.clientY - rect.top - d / 2}px`;
  if (getComputedStyle(b).position === 'static') b.style.position = 'relative';
  b.style.overflow = 'hidden';
  b.appendChild(s);
  setTimeout(() => s.remove(), 650);
});
