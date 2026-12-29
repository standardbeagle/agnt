// Kestrel Grid Pulse, live view.
// Telemetry streams one sample a second; the renderer scrolls between samples
// on requestAnimationFrame so the charts glide instead of stepping. A failed
// fetch is never silent: the panel goes stale, the failure is logged, the
// fetch retries with backoff, and the first good sample plays a "recovered" pulse.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const HISTORY = 90;
const STEP_MS = 1000;
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const series = {load: [], freq: [], renew: [], latency: []};
let tick = 0, sites = [], siteState = [], lastSampleAt = 0;
let failures = 0, retryAt = 0, timer = 0, link = 'loading';

// ---- canvas helpers -------------------------------------------------------
function fit(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return {g, w, h};
}
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

// Smooth area chart with a glowing leading edge. `shift` (0..1) scrolls the
// window left between samples.
function drawChart(canvas, data, color, lo, hi, {shift = 0, span = HISTORY, band = null, fmt = (v) => v.toFixed(0), axis = true} = {}) {
  const {g, w, h} = fit(canvas);
  if (data.length < 2) return;
  const padR = axis ? 54 : 18, padT = 8, padB = axis ? 8 : 0, cw = w - padR, ch = h - padT - padB;
  const X = (i) => ((i - shift) / (span - 2)) * cw;
  const Y = (v) => padT + ch - ((v - lo) / (hi - lo)) * ch;
  if (axis) {
    g.font = `13px ${css('--mono')}`; g.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) * i) / 4, y = Y(v);
      g.strokeStyle = css('--chart-grid'); g.lineWidth = 1; g.beginPath(); g.moveTo(0, y); g.lineTo(cw, y); g.stroke();
      g.fillStyle = css('--ink-3'); g.fillText(fmt(v), cw + 10, y);
    }
  }
  if (band) {
    g.fillStyle = rgba(color, 0.06); g.fillRect(0, Y(band[1]), cw, Y(band[0]) - Y(band[1]));
    g.setLineDash([4, 6]); g.strokeStyle = rgba(color, 0.35); g.beginPath(); g.moveTo(0, Y((band[0] + band[1]) / 2)); g.lineTo(cw, Y((band[0] + band[1]) / 2)); g.stroke(); g.setLineDash([]);
  }
  g.save(); g.beginPath(); g.rect(0, 0, cw, h); g.clip();
  const path = () => {
    g.beginPath();
    data.forEach((v, i) => {
      const x = X(i), y = Y(v);
      if (!i) return g.moveTo(x, y);
      const px = X(i - 1), py = Y(data[i - 1]), mx = (px + x) / 2;
      g.bezierCurveTo(mx, py, mx, y, x, y);
    });
  };
  // area
  path(); g.lineTo(X(data.length - 1), h); g.lineTo(X(0), h); g.closePath();
  const grad = g.createLinearGradient(0, padT, 0, h);
  grad.addColorStop(0, rgba(color, 0.32)); grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad; g.fill();
  // glow line
  path(); g.strokeStyle = color; g.lineWidth = 2; g.shadowColor = color; g.shadowBlur = +css('--chart-glow') || 0; g.stroke();
  g.shadowBlur = 0; g.restore();
  // leading point
  const lx = X(data.length - 1), ly = Y(data[data.length - 1]);
  if (lx <= cw + 1) {
    const halo = g.createRadialGradient(lx, ly, 0, lx, ly, 18);
    halo.addColorStop(0, rgba(color, 0.55)); halo.addColorStop(1, rgba(color, 0));
    g.fillStyle = halo; g.beginPath(); g.arc(lx, ly, 18, 0, 7); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(lx, ly, 3.2, 0, 7); g.fill();
  }
}

// Each tile shows its number the way it is read: load as a trend, frequency as
// the distance from 50 Hz, renewables as a part of the whole, latency poll by poll.
const SIDE = 18;   // the tiles' own side padding

// A 49.95 to 50.05 Hz scale: where the last half minute has been, and now.
function drawTuner(canvas, data, color) {
  const {g, w} = fit(canvas);
  if (!data.length) return;
  const x = (hz) => SIDE + (Math.max(-0.05, Math.min(0.05, hz - 50)) + 0.05) * 10 * (w - 2 * SIDE), y = 26;
  for (let i = 0; i <= 20; i++) {
    const len = i === 10 ? 20 : i % 5 ? 6 : 11;
    g.fillStyle = css(i === 10 ? '--ink-2' : '--line-2'); g.fillRect(x(49.95 + i * 0.005) - 1, y - len / 2, 2, len);
  }
  const recent = data.slice(-30), at = x(data[data.length - 1]);
  const a = x(Math.min(...recent)), b = x(Math.max(...recent));
  g.fillStyle = rgba(color, 0.28); g.beginPath(); g.roundRect(a, y - 4, Math.max(8, b - a), 8, 4); g.fill();
  g.fillStyle = color; g.shadowColor = color; g.shadowBlur = 10; g.beginPath(); g.roundRect(at - 2.5, y - 12, 5, 24, 2.5); g.fill(); g.shadowBlur = 0;
}
// The renewable part of everything on the grid.
function drawShare(canvas, data, color) {
  const {g, w} = fit(canvas);
  if (!data.length) return;
  const full = w - 2 * SIDE, y = 20, h = 12, part = full * data[data.length - 1] / 100;
  g.fillStyle = css('--line'); g.beginPath(); g.roundRect(SIDE, y, full, h, 3); g.fill();
  g.fillStyle = color; g.beginPath(); g.roundRect(SIDE, y, part, h, [3, 0, 0, 3]); g.fill();
  g.fillStyle = css('--ink'); g.fillRect(SIDE + part - 1, y - 4, 2, h + 8);
}
// One dot per poll; a slow answer turns amber.
function drawPolls(canvas, data, color, slow) {
  const {g, w, h} = fit(canvas);
  const n = 26, d = data.slice(-n), step = (w - 2 * SIDE - 6) / (n - 1), lo = 30, hi = Math.max(58, ...d);
  g.fillStyle = css('--line'); g.fillRect(SIDE, h - 11, w - 2 * SIDE, 1);
  d.forEach((v, i) => {
    const last = i === d.length - 1;
    g.fillStyle = v > 70 ? slow : rgba(color, last ? 1 : 0.55);
    g.beginPath(); g.arc(SIDE + 3 + (n - d.length + i) * step, h - 14 - ((v - lo) / (hi - lo)) * (h - 20), last ? 4 : 2.4, 0, 7); g.fill();
  });
}

function render() {
  const shift = REDUCED || link !== 'live' && link !== 'recovered' ? 0 : Math.min(1, (performance.now() - lastSampleAt) / STEP_MS);
  const A = css('--chart-a'), B = css('--chart-b');
  drawChart($('#c-load'), series.load, A, 340, 480, {shift});
  drawChart($('#c-freq'), series.freq, B, 49.9, 50.1, {shift, band: [49.95, 50.05], fmt: (v) => v.toFixed(2)});
  const recent = series.load.slice(-40), lo = Math.min(...recent), hi = Math.max(...recent), pad = (hi - lo) * 0.25 || 1;
  drawChart($('#t-load .spark'), recent, A, lo - pad, hi + pad * 2, {shift, span: 40, axis: false});
  drawTuner($('#t-freq .spark'), series.freq, B);
  drawShare($('#t-renew .spark'), series.renew, A);
  drawPolls($('#t-lat .spark'), series.latency, css('--ink-2'), B);
}
function loop() { render(); if (!REDUCED) requestAnimationFrame(loop); }

// ---- topology -------------------------------------------------------------
const VB = {x: 60, y: 26, w: 760, h: 308};   // matches the svg viewBox
async function loadTopology() {
  const {sites: s, links} = await fetchJSON('/api/topology');
  sites = s;
  const by = Object.fromEntries(s.map((x) => [x.id, x]));
  const curve = (a, b) => { const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - Math.abs(a.x - b.x) * 0.12; return `M${a.x} ${a.y} Q${mx} ${my} ${b.x} ${b.y}`; };
  $('#topo').innerHTML = `
    <defs>
      <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      <radialGradient id="node-halo"><stop offset="0" stop-color="${css('--cyan')}" stop-opacity=".45"/><stop offset="1" stop-color="${css('--cyan')}" stop-opacity="0"/></radialGradient>

    </defs>
    <rect x="${VB.x}" y="${VB.y}" width="${VB.w}" height="${VB.h}" fill="none"/>
    <text class="region" x="78" y="50">Harrow Basin</text><text class="region" x="78" y="318">Calder Valley</text><text class="region" x="650" y="318">Wynd Coast</text>
    <g class="links">${links.map(([a, b]) => `<path class="link" d="${curve(by[a], by[b])}"/>`).join('')}</g>
    <g class="flows" filter="url(#glow)">${links.map(([a, b], i) => `<path class="flow" style="animation-delay:${-(i * 0.37).toFixed(2)}s" d="${curve(by[a], by[b])}"/>`).join('')}</g>
    <g class="nodes">${s.map((x) => `<g class="node ${x.kind}" data-id="${x.id}" transform="translate(${x.x} ${x.y})">
      <circle class="halo" r="26" fill="url(#node-halo)"/><circle class="ring" r="11"/><circle class="core" r="5" filter="url(#glow)"/></g>`).join('')}</g>`;
  placePins();
}
function placePins() {
  const map = $('#map'), W = map.clientWidth, H = map.clientHeight;
  const k = Math.min(W / VB.w, H / VB.h), ox = (W - VB.w * k) / 2 - VB.x * k, oy = (H - VB.h * k) / 2 - VB.y * k;
  const st = Object.fromEntries(siteState.map((x) => [x.id, x]));
  $('#pins').innerHTML = sites.map((s) => {
    const d = st[s.id];
    return `<button class="pin ${d?.status === 'degraded' ? 'degraded' : ''}" type="button" style="left:${ox + s.x * k}px;top:${oy + s.y * k + 18}px">${s.name}<small>${d ? d.load + ' MW' : '—'}</small></button>`;
  }).join('');
  for (const n of $$('#topo .node')) {
    const d = st[n.dataset.id];
    n.classList.toggle('degraded', d?.status === 'degraded');
    n.querySelector('.core').setAttribute('r', d ? (3.5 + d.load / 22).toFixed(1) : 5);
  }
}

// ---- resilient telemetry --------------------------------------------------
async function fetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${url.split('?')[0]}`);
  return r.json();
}
function setLink(state, text) {
  link = state;
  $('#live').dataset.state = state;
  $('#live-text').textContent = text;
  for (const el of $$('.tile, .map-card, .chart-card')) el.dataset.state = state;
}
async function poll() {
  clearTimeout(timer);
  try {
    const d = await fetchJSON(`/api/telemetry?tick=${tick}${series.load.length ? '' : '&hist=1'}`);
    if (d.history) for (const k of Object.keys(series)) series[k] = d.history.map((x) => x[k]);
    else for (const k of Object.keys(series)) series[k].push(d[k]);
    for (const k of Object.keys(series)) series[k] = series[k].slice(-HISTORY);
    $('#t-load .v').textContent = d.load.toFixed(0);
    $('#t-freq .v').textContent = d.freq.toFixed(3);
    $('#t-renew .v').textContent = d.renew.toFixed(1);
    $('#t-lat .v').textContent = d.latency;
    siteState = d.sites; placePins();
    lastSampleAt = performance.now();
    if (failures) {
      console.info(`telemetry recovered after ${failures} failed attempt(s)`);
      failures = 0;
      setLink('recovered', 'Recovered');
      setTimeout(() => link === 'recovered' && setLink('live', 'Live'), 2400);
    } else if (link !== 'recovered') setLink('live', 'Live');
    tick++;
    $('#clock').textContent = clockAt(tick);
    $('#elapsed').textContent = tick;
    if (REDUCED) render();
    timer = setTimeout(poll, STEP_MS);
  } catch (e) {
    failures++;
    const wait = Math.min(8000, 1000 * 2 ** (failures - 1));
    console.error(`telemetry fetch failed: ${e.message} (retrying with backoff)`);
    console.info(`telemetry retry ${failures} in ${wait / 1000}s`);
    setLink('stale', 'Stale, retrying');
    retryAt = Date.now() + wait;
    timer = setTimeout(poll, wait);
  }
}
setInterval(() => {
  if (link !== 'stale') return;
  const s = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
  for (const t of $$('.sb-text')) t.textContent = `Telemetry interrupted, retrying in ${s}s`;
}, 250);
for (const b of $$('.btn-retry')) b.addEventListener('click', () => poll());

const clockAt = (t) => { const s = 14 * 3600 + 20 * 60 + t; const p = (n) => String(n).padStart(2, '0'); return `${p(Math.floor(s / 3600) % 24)}:${p(Math.floor(s / 60) % 60)}:${p(((s % 60) + 60) % 60)}`; };

// ---- feed + incidents -----------------------------------------------------
let seen = new Set();
async function pollEvents() {
  try {
    const {events} = await fetchJSON(`/api/events?tick=${tick}`);
    $('#events').innerHTML = events.map((e) =>
      `<li class="${e.level} ${seen.size && !seen.has(e.id) ? 'fresh' : ''}"><span class="lvl"></span><div class="meta"><span>${e.kind}</span><time>${clockAt(e.tick)}</time></div>${e.text}</li>`).join('');
    seen = new Set(events.map((e) => e.id));
    const {incidents} = await fetchJSON(`/api/incidents?tick=${tick}`);
    $('#inc-count').textContent = incidents.length;
    $('#incident-list').innerHTML = incidents.map((i) =>
      `<div class="incident ${i.sev}"><span class="sev">${i.sev.toUpperCase()}</span><b>${i.id}</b> ${i.title}<small>${i.site}, opened ${i.age} ago, ${i.owner}</small></div>`).join('');
  } catch (e) {
    console.error('event feed failed: ' + e.message);
  }
}

const drawer = (open) => { $('#drawer').classList.toggle('open', open); $('#scrim').classList.toggle('open', open); $('#drawer').setAttribute('aria-hidden', String(!open)); };
$('#open-incidents').addEventListener('click', () => drawer(true));
$('#close-drawer').addEventListener('click', () => drawer(false));
$('#scrim').addEventListener('click', () => drawer(false));
window.addEventListener('resize', () => { placePins(); render(); });

await loadTopology().catch((e) => console.error('topology failed: ' + e.message));
await poll();
await pollEvents();
setInterval(pollEvents, 4000);
loop();
