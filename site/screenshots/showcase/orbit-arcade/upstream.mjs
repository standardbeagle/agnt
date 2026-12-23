// Upstream for the Orbit Arcade showcase: the game lobby of Kitebyte, an
// invented indie studio. Every file under app/ is read on every request with
// Cache-Control: no-store, so an agent's source edit shows on the next reload.
// The API is deterministic (fixed data, a tick counter instead of a clock).
//
//   /                     app/index.html (the live sources the agent edits)
//   /amazing/             app/amazing/   (the target state, for comparison)
//   /__stage/<name>/      stages/<name>/ (one snapshot per story beat)
//   /api/games            featured games
//   /api/leaderboard?tick=N  ranked players; scores advance with N
//   /api/party            party roster + chat backlog
//
// Loopback only; PORT from env, default 8063.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8063;
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png'};

const GAMES = [
  {id: 'halcyon', title: 'Halcyon Drift', genre: 'Anti-grav racing', players: '1-4', online: 1842, hue: 190,
    blurb: 'Thread a ring of seven moons at 900 km/h. Drift too wide and gravity keeps you.', event: 'Moonrise Cup is live'},
  {id: 'moth', title: 'Moth & Lantern', genre: 'Co-op light puzzles', players: '2', online: 655, hue: 42,
    blurb: 'One of you carries the light, the other casts the shadows that open the way.'},
  {id: 'reef', title: 'Ricochet Reef', genre: 'Undersea pinball brawler', players: '2-8', online: 1210, hue: 320,
    blurb: 'Bank off coral, chain off eels, knock your friends into the trench.'},
  {id: 'spindle', title: 'Spindle Knights', genre: 'Loom tactics', players: '1v1', online: 388, hue: 265,
    blurb: 'Weave your army thread by thread. Cut the right one and their line unravels.'},
  {id: 'courier', title: 'Comet Courier', genre: 'Cosy delivery', players: '1-4', online: 902, hue: 150,
    blurb: 'Parcels for the asteroid belt. Tips are better if nothing arrives on fire.'},
  {id: 'choir', title: 'Ember Choir', genre: 'Rhythm', players: '1-6', online: 517, hue: 12,
    blurb: 'Every note you hit lights a lantern on the hill. Miss and the hill hears it.'},
];

const PLAYERS = [
  ['vexa.wav', 'EU', 'halcyon', 98450, 14], ['Plum Comet', 'NA', 'reef', 97120, 9], ['byteBadger', 'APAC', 'halcyon', 95880, 6],
  ['NoodleKnight', 'EU', 'spindle', 94210, 11], ['Sundae Vortex', 'NA', 'choir', 93905, 3], ['Quill', 'SA', 'moth', 92760, 8],
  ['MarbleFox', 'EU', 'reef', 91340, 2], ['orbitkid', 'APAC', 'courier', 90015, 5], ['Lux Ferrous', 'NA', 'halcyon', 89670, 7],
  ['tidal_tam', 'OCE', 'choir', 88420, 4],
];

// Scores move with the tick, not the clock, so every run renders the same frames.
function leaderboard(tick) {
  const rows = PLAYERS.map(([name, region, game, base, streak], i) => {
    let gain = 0;
    for (let t = 1; t <= tick; t++) gain += 40 + ((i * 37 + t * 53) % 90) + (i === 2 && t % 3 === 0 ? 900 : 0);
    return {name, region, game, score: base + gain, streak, delta: tick ? ((i * 31 + tick * 17) % 9) - 3 : 0};
  });
  rows.sort((a, b) => b.score - a.score);
  return rows.map((r, i) => ({rank: i + 1, ...r}));
}

const PARTY = {
  name: 'Lantern Squad', code: 'K7-MOTH', capacity: 4,
  members: [
    {name: 'you', status: 'ready', hue: 190}, {name: 'Quill', status: 'ready', hue: 42},
    {name: 'MarbleFox', status: 'ready', hue: 320}, {name: 'orbitkid', status: 'picking', hue: 150},
  ],
  chat: [
    {from: 'Quill', text: 'moonrise cup in 4 min, who is driving?'},
    {from: 'MarbleFox', text: 'me. last time orbitkid drove us into moon three'},
    {from: 'orbitkid', text: 'moon three was in the wrong place'},
    {from: 'Quill', text: 'it is a moon. it is always in the same place'},
    {from: 'MarbleFox', text: 'ready when you are'},
  ],
};

const send = (res, code, type, body) => {
  res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'});
  res.end(body);
};

function serveFile(res, root, rel) {
  const file = path.resolve(root, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
  if (!file.startsWith(root + path.sep)) return send(res, 403, 'text/plain', 'forbidden');
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    res.writeHead(301, {Location: rel + '/'}); return res.end();
  }
  if (!fs.existsSync(file)) return send(res, 404, 'text/plain', 'not found');
  send(res, 200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file));
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (p === '/api/games') return send(res, 200, 'application/json', JSON.stringify(GAMES));
  if (p === '/api/leaderboard') return send(res, 200, 'application/json', JSON.stringify(leaderboard(Number(u.searchParams.get('tick')) || 0)));
  if (p === '/api/party') return send(res, 200, 'application/json', JSON.stringify(PARTY));
  const stage = p.match(/^\/__stage\/([a-z0-9-]+)(\/.*)?$/);
  if (stage) {
    if (!stage[2]) { res.writeHead(301, {Location: p + '/'}); return res.end(); }
    return serveFile(res, path.join(here, 'stages', stage[1]), stage[2]);
  }
  serveFile(res, path.join(here, 'app'), p);
}).listen(PORT, '127.0.0.1', () => console.log(`orbit-arcade upstream on http://127.0.0.1:${PORT}/`));
