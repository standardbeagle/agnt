// Upstream for the Lumen Studio showcase: the Lumenfold "Fold One" launch page
// and configurator. Every file under app/ (or APP_DIR) is read on every request
// with Cache-Control: no-store, so an agent's source edit shows on the next
// reload. Deterministic catalog API. Loopback only; PORT from env (default 8062).
//
//   GET /api/catalog      finishes, shades, arms, light range and prices
//   GET /hero.svg         served after HERO_DELAY_MS (default 700) — a slow asset,
//                         like a real CDN image, so an undimensioned <img> shifts layout
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8062;
const APP = path.resolve(here, process.env.APP_DIR || 'app');
const HERO_DELAY_MS = Number(process.env.HERO_DELAY_MS ?? 700);
const MIME = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.webp': 'image/webp'};

const CATALOG = {
  product: 'Fold One',
  base: 289,
  finishes: [
    {id: 'graphite', name: 'Graphite', hex: '#2b2a28', metal: '#3a3835'},
    {id: 'bone', name: 'Bone', hex: '#e8e0d2', metal: '#cfc6b6'},
    {id: 'brass', name: 'Brass', hex: '#c9964f', metal: '#a87a3a', add: 40},
    {id: 'sage', name: 'Sage', hex: '#8e9a84', metal: '#76826c'},
    {id: 'oxide', name: 'Oxide', hex: '#a4553a', metal: '#86432c', add: 20},
  ],
  shades: [{id: 'dome', name: 'Dome'}, {id: 'cone', name: 'Cone', add: 15}, {id: 'drum', name: 'Drum', add: 25}],
  arms: [{id: 'short', name: 'Short', cm: 38}, {id: 'long', name: 'Long', cm: 52, add: 30}],
  light: {min: 2200, max: 5000, step: 100, default: 2700},
  tiers: [
    {id: 'one', name: 'Fold One', price: 289, blurb: 'One lamp, one shade, the 2200-5000K light engine.', items: ['Choice of finish', 'Dome shade', 'Short arm', '2-year warranty']},
    {id: 'pro', name: 'Fold Pro', price: 389, blurb: 'Every joint, every shade, app-tuned light.', items: ['All three shades', 'Long arm', 'Circadian schedule', '5-year warranty'], featured: true},
    {id: 'studio', name: 'Studio Kit', price: 689, blurb: 'Two lamps and a desk clamp for a shared bench.', items: ['Two Fold Pro lamps', 'Steel desk clamp', 'Sync between lamps', '5-year warranty']},
  ],
};

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/catalog') { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); return res.end(JSON.stringify(CATALOG)); }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/hero.svg' && HERO_DELAY_MS) await new Promise((r) => setTimeout(r, HERO_DELAY_MS));
  const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  const file = path.resolve(APP, rel);
  if (!file.startsWith(APP + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
  res.end(fs.readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log(`lumen-studio upstream on http://127.0.0.1:${PORT}/ (app: ${path.relative(here, APP)})`));
