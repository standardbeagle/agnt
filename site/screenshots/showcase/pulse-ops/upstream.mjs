// Upstream for the Pulse Ops showcase: the Kestrel Grid operations console.
// Every file under app/ (or APP_DIR) is read on every request with
// Cache-Control: no-store, so an agent's source edit shows on the next reload.
// The API is deterministic: telemetry and events are pure functions of the
// tick the page asks for (the page counts ticks from 0), so every take streams
// the same numbers. Loopback only; PORT from env (default 8061).
//
//   GET  /api/topology            sites + links (static)
//   GET  /api/telemetry?tick=N    one sample per series at tick N (+ 90-tick history when hist=1)
//   GET  /api/events?tick=N       the event feed up to tick N (newest first, 14)
//   GET  /api/incidents?tick=N    open incidents at tick N
//   POST /api/_fault?on=1|0       a REAL ingest outage: telemetry answers 503 while on
//                                 (the demo's genuine http_5xx; chaos rules are separate)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8061;
const APP = path.resolve(here, process.env.APP_DIR || 'app');
const MIME = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json'};

// ---- deterministic data ---------------------------------------------------
const hash = (n) => { let x = (n | 0) ^ 0x9e3779b9; x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const noise = (t, s) => { const i = Math.floor(t), f = t - i, a = hash(i * 131 + s), b = hash((i + 1) * 131 + s); return a + (b - a) * (f * f * (3 - 2 * f)); };

const SITES = [
  {id: 'HRN', name: 'Harrow North', kind: 'solar', x: 120, y: 92},
  {id: 'BLK', name: 'Blackwater', kind: 'storage', x: 300, y: 60},
  {id: 'FEN', name: 'Fenwick Yard', kind: 'substation', x: 470, y: 120},
  {id: 'OSP', name: 'Osprey Ridge', kind: 'wind', x: 640, y: 70},
  {id: 'CAL', name: 'Calder Mill', kind: 'substation', x: 210, y: 230},
  {id: 'MER', name: 'Mere Point', kind: 'storage', x: 400, y: 260},
  {id: 'TOR', name: 'Tor Hollow', kind: 'solar', x: 590, y: 225},
  {id: 'WYN', name: 'Wynd Quay', kind: 'wind', x: 740, y: 190},
  {id: 'ASH', name: 'Ashby Cross', kind: 'substation', x: 330, y: 160},
];
const LINKS = [['HRN', 'BLK'], ['BLK', 'FEN'], ['FEN', 'OSP'], ['HRN', 'CAL'], ['CAL', 'ASH'], ['ASH', 'BLK'], ['ASH', 'FEN'],
  ['ASH', 'MER'], ['MER', 'TOR'], ['TOR', 'FEN'], ['TOR', 'WYN'], ['OSP', 'WYN'], ['CAL', 'MER']];

const sample = (t) => ({
  tick: t,
  load: +(412 + 38 * Math.sin(t / 23) + 14 * Math.sin(t / 7.3) + 22 * (noise(t / 3, 1) - 0.5)).toFixed(1),
  freq: +(50 + 0.042 * Math.sin(t / 11) + 0.03 * (noise(t / 2, 2) - 0.5) - (t % 120 >= 2 && t % 120 < 9 ? 0.06 : 0)).toFixed(3),
  latency: Math.round(38 + 10 * noise(t / 4, 3) + (t % 120 >= 2 && t % 120 < 9 ? 46 : 0)),
  renew: +(61 + 9 * Math.sin(t / 37) + 4 * (noise(t / 5, 4) - 0.5)).toFixed(1),
});
const siteState = (t) => SITES.map((s, i) => {
  const v = noise(t / 9, 10 + i);
  const degraded = (s.id === 'TOR' && t % 120 >= 3 && t % 120 < 30);
  return {id: s.id, load: Math.round(30 + 60 * v), status: degraded ? 'degraded' : 'ok'};
});

const EVT = [
  ['info', 'Dispatch', 'Battery dispatch scheduled at {s}'], ['ok', 'Telemetry', '{s} heartbeat restored'],
  ['warn', 'Frequency', 'Frequency dip 49.94 Hz near {s}'], ['info', 'Market', 'Day-ahead price accepted for {s}'],
  ['ok', 'Maintenance', 'Inverter firmware verified at {s}'], ['warn', 'Thermal', 'Transformer oil temp high at {s}'],
  ['info', 'Forecast', 'Wind forecast revised for {s}'], ['crit', 'Protection', 'Breaker trip on feeder 4 at {s}'],
];
const eventAt = (k) => {
  const e = EVT[Math.floor(hash(k * 7 + 5) * EVT.length)];
  const s = SITES[Math.floor(hash(k * 13 + 1) * SITES.length)];
  return {id: k, tick: k * 4 - 56, level: e[0], kind: e[1], text: e[2].replace('{s}', s.name), site: s.id};
};
const events = (t) => { const out = []; for (let k = Math.floor((t + 56) / 4); k >= 0 && out.length < 14; k--) out.push(eventAt(k)); return out; };
const incidents = (t) => [
  {id: 'INC-2207', sev: 'high', title: 'Feeder 4 breaker trip', site: 'Tor Hollow', age: '4m', owner: 'R. Okafor'},
  {id: 'INC-2206', sev: 'med', title: 'Transformer oil temperature', site: 'Fenwick Yard', age: '19m', owner: 'J. Varga'},
  {id: 'INC-2203', sev: 'low', title: 'Telemetry gap on WYN-02', site: 'Wynd Quay', age: '1h', owner: 'unassigned'},
].slice(0, t < 40 ? 2 : 3);

let fault = false;
const json = (res, code, body) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(body)); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const t = Math.max(0, Math.floor(Number(u.searchParams.get('tick')) || 0));
  switch (u.pathname) {
    case '/api/topology': return json(res, 200, {sites: SITES, links: LINKS});
    case '/api/telemetry':
      if (fault) return json(res, 503, {error: 'ingest node kg-ingest-2 unavailable'});
      return json(res, 200, {...sample(t), sites: siteState(t),
        history: u.searchParams.get('hist') ? Array.from({length: 90}, (_, i) => sample(t - 89 + i)) : undefined});
    case '/api/events': return json(res, 200, {events: events(t)});
    case '/api/incidents': return json(res, 200, {incidents: incidents(t)});
    case '/api/_fault': fault = u.searchParams.get('on') === '1'; return json(res, 200, {fault});
    case '/favicon.ico': res.writeHead(204); return res.end();
  }
  const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  const file = path.resolve(APP, rel);
  if (!file.startsWith(APP + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
  res.end(fs.readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log(`pulse-ops upstream on http://127.0.0.1:${PORT}/ (app: ${path.relative(here, APP)})`));
