// Kestrel Grid Ops Console — live view.
const $ = (s) => document.querySelector(s);
const HISTORY = 90;
const series = {load: [], freq: []};
let tick = 0;
let sites = [];

// ---- charts ---------------------------------------------------------------
function drawChart(canvas, data, color, lo, hi) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  g.strokeStyle = '#20384a'; g.lineWidth = 1;
  for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(0, (h * i) / 4); g.lineTo(w, (h * i) / 4); g.stroke(); }
  if (data.length < 2) return;
  g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
  data.forEach((v, i) => {
    const x = (i / (HISTORY - 1)) * w, y = h - ((v - lo) / (hi - lo)) * h;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  });
  g.stroke();
}
function drawCharts() {
  drawChart($('#c-load'), series.load, '#4cd3c6', 320, 500);
  drawChart($('#c-freq'), series.freq, '#ffb547', 49.9, 50.1);
}

// ---- topology -------------------------------------------------------------
async function loadTopology() {
  const {sites: s, links} = await (await fetch('/api/topology')).json();
  sites = s;
  const byId = Object.fromEntries(s.map((x) => [x.id, x]));
  $('#topo').innerHTML = links.map(([a, b]) =>
    `<line x1="${byId[a].x}" y1="${byId[a].y}" x2="${byId[b].x}" y2="${byId[b].y}" stroke="#5f8ea6" stroke-width="2"/>`).join('') +
    s.map((x) => `<circle class="${x.kind}" cx="${x.x}" cy="${x.y}" r="7"/>`).join('') + '<text x="24" y="40">Harrow Basin</text><text x="24" y="300">Calder Valley</text><text x="748" y="300">Wynd Coast</text>';
  placePins();
}
function placePins(state = []) {
  const map = $('#map'), W = map.clientWidth, H = map.clientHeight;
  const k = Math.min(W / 860, H / 320), ox = (W - 860 * k) / 2, oy = 0;
  const st = Object.fromEntries(state.map((x) => [x.id, x]));
  $('#pins').innerHTML = sites.map((s) =>
    `<button class="pin ${st[s.id]?.status === 'degraded' ? 'degraded' : ''}" style="left:${ox + s.x * k}px;top:${oy + s.y * k + 22}px">${s.name}</button>`).join('');
}

// ---- live data ------------------------------------------------------------
let failures = 0;
const LINK = {live: '● LIVE', stale: '● RECONNECTING', recovered: '● RECOVERED'};
function setLink(state) {
  document.body.dataset.link = state;
  $('#live').className = 'live ' + state;
  $('#live').textContent = LINK[state];
}
async function poll() {
  try {
    const r = await fetch(`/api/telemetry?tick=${tick}${series.load.length ? '' : '&hist=1'}`);
    if (!r.ok) throw new Error(`HTTP ${r.status} from /api/telemetry`);
    const d = await r.json();
    if (d.history) { series.load = d.history.map((x) => x.load); series.freq = d.history.map((x) => x.freq); }
    else { series.load.push(d.load); series.freq.push(d.freq); }
    series.load = series.load.slice(-HISTORY); series.freq = series.freq.slice(-HISTORY);
    $('#t-load .tile-val').textContent = d.load.toFixed(0);
    $('#t-freq .tile-val').textContent = d.freq.toFixed(3);
    $('#t-renew .tile-val').textContent = d.renew.toFixed(1);
    $('#t-lat .tile-val').textContent = d.latency;
    placePins(d.sites);
    drawCharts();
    if (failures) {
      console.info(`telemetry recovered after ${failures} failed attempt(s)`);
      failures = 0;
      setLink('recovered');
      setTimeout(() => setLink('live'), 2400);
    }
    $('#updated').textContent = 'updated ' + new Date().toLocaleTimeString();
    tick++;
    setTimeout(poll, 1000);
  } catch (e) {
    failures++;
    const wait = Math.min(8000, 1000 * 2 ** (failures - 1));
    console.error(`telemetry fetch failed: ${e.message} (retrying with backoff)`);
    console.info(`telemetry retry ${failures} in ${wait / 1000}s`);
    setLink('stale');
    setTimeout(poll, wait);
  }
}

async function pollEvents() {
  try {
    const {events} = await (await fetch(`/api/events?tick=${tick}`)).json();
    $('#events').innerHTML = events.map((e) =>
      `<li class="${e.level}"><span class="lvl"></span>${e.text}<time>T${e.tick < 0 ? "" : "+"}${e.tick}s</time></li>`).join('');
    const {incidents} = await (await fetch(`/api/incidents?tick=${tick}`)).json();
    $('#inc-count').textContent = incidents.length;
    $('#incident-list').innerHTML = incidents.map((i) =>
      `<div class="incident ${i.sev}"><b>${i.id}</b> ${i.title}<small>${i.site} · ${i.age} · ${i.owner}</small></div>`).join('');
  } catch (e) { /* ignore */ }
}

$('#open-incidents').addEventListener('click', () => $('#drawer').classList.add('open'));
$('#close-drawer').addEventListener('click', () => $('#drawer').classList.remove('open'));
window.addEventListener('resize', () => { drawCharts(); placePins(); });

await loadTopology();
await poll();
await pollEvents();
setInterval(pollEvents, 4000);
