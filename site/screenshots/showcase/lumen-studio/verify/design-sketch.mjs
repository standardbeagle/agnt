// Lumen design-mode + sketch verification. node sc-lumen.mjs <appDir> <upPort> <proxyPort>
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';

const [appDir, upPort, proxyPort] = process.argv.slice(2);
const SOCK = process.env.AGNT_SOCKET;
const ID = 'sc-lumen-dm';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (line, data) => { let out = line; if (data !== undefined) { const b = Buffer.from(JSON.stringify(data)).toString('base64'); out += ` -- ${b.length}\n${b}`; } return out + ';;\n'; };
function conn(sock) {
  const c = net.createConnection(sock); let buf = ''; const q = [];
  c.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf(';;')) >= 0) { const r = buf.slice(0, i).trim(); buf = buf.slice(i + 2); q.shift()?.(r); } });
  return {req: (l, d) => new Promise((res, rej) => { q.push((r) => (r.startsWith('ERR') ? rej(new Error(l + ': ' + r)) : res(r))); c.write(frame(l, d)); }), end: () => c.end()};
}
const stage = (st) => { const src = path.join(appDir, 'stages', st); for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(appDir, 'app', f)); };

process.on('uncaughtException', (e) => { console.error('FATAL', e.message); try { up.kill(); } catch {} process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('FATAL', e && e.message); try { up.kill(); } catch {} process.exit(1); });
const up = spawn('node', [path.join(appDir, 'upstream.mjs')], {env: {...process.env, PORT: upPort}, stdio: 'inherit'});
await sleep(500);
const dc = conn(SOCK);
await dc.req(`SESSION ATTACH ${appDir}`).catch(() => {});
await dc.req(`PROXY STOP ${ID}`).catch(() => {});
await dc.req(`PROXY START ${ID} http://127.0.0.1:${upPort} ${proxyPort}`, {path: appDir});
const browser = await chromium.launch({args: ['--no-sandbox']});
const pg = await (await browser.newContext({viewport: {width: 1920, height: 1080}})).newPage();
pg.on('pageerror', (e) => console.log('  pageerror:', e.message));
const cf = () => pg.frames().find((f) => f.name() === '__devtool_content_frame');
async function load() {
  await pg.goto(`http://127.0.0.1:${proxyPort}/`, {waitUntil: 'load'});
  for (let i = 0; i < 75 && !cf(); i++) await sleep(200);
  await cf().waitForFunction(() => window.__devtool && window.__devtool.design && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 20000});
  await sleep(1500);
}

// ---- design mode on the order summary (stage 01) ----
stage('01-audit');
await load();
await cf().evaluate(() => document.querySelector('.summary').scrollIntoView({block: 'center'}));
await sleep(400);
const ALTS = [
  {name: 'off-brand gradient', html: '<div style="background:linear-gradient(135deg,#7b2ff7,#f107a3);padding:16px;border-radius:16px;font-family:Poppins"><div class="summary-name">Fold One</div><div class="summary-price">$289</div></div><button class="btn btn-buy" type="button">Add to bag</button>'},
  {name: 'split header', html: '<div class="summary-top"><div><div class="summary-name" id="sum-name">Fold One</div><div class="summary-line" id="sum-line">Graphite · Dome · Short arm</div></div><div class="summary-price" id="sum-price">$289</div></div><button class="btn btn-buy" type="button">Reserve yours</button><div class="summary-note">Free shipping · ships in March · 30-night trial</div>'},
  {name: 'price first', html: '<div class="summary-price" id="sum-price">$289</div><div class="summary-name" id="sum-name">Fold One</div><div class="summary-line" id="sum-line">Graphite · Dome · Short arm</div><button class="btn btn-buy" type="button" style="margin-top:24px">Reserve yours</button>'},
  {name: 'compact row', html: '<div class="summary-top" style="align-items:center;margin-bottom:0"><div><div class="summary-name" id="sum-name">Fold One</div><div class="summary-price" id="sum-price">$289</div></div><button class="btn btn-buy" type="button" style="width:auto">Reserve</button></div>'},
];
const dm = await cf().evaluate(async (alts) => {
  const D = window.__devtool.design; D.start();
  D.selectElement(document.querySelector('.summary'));
  await new Promise((r) => setTimeout(r, 800));
  const out = alts.map((a) => ({name: a.name, r: D.addAlternative(a.html, {label: 'variation', note: a.name})}));
  const st = D.getState();
  return {results: out.map((o) => ({name: o.name, ok: !!o.r.success, clashes: o.r.clashes || (o.r.rejected && o.r.rejected[0] && o.r.rejected[0].clashes) || o.r.error || null, raw: o.r.success ? undefined : JSON.stringify(o.r).slice(0, 300)})), count: st.alternativesCount};
}, ALTS);
console.log('design mode:', JSON.stringify(dm, null, 1));
await cf().evaluate(() => { const D = window.__devtool.design; D.applyAlternative(D.getState().alternativesCount - 3); });
await sleep(700);
await pg.screenshot({path: path.join(appDir, 'shots', '01-audit-designmode-1920.png')});
await cf().evaluate(() => window.__devtool.design.stop());

// ---- sketch in the empty pricing slot (stage 02) ----
stage('02-design-mode');
await load();
await cf().evaluate(() => document.querySelector('.todo').scrollIntoView({block: 'center'}));
await sleep(500);
const fb = await (await cf().frameElement()).boundingBox();
const todo = await cf().evaluate(() => { const r = document.querySelector('.todo').getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height, sy: scrollY}; });
const zoom = fb.width / (await cf().evaluate(() => innerWidth));
console.log('frame', fb, 'zoom', zoom, 'todo', todo);
await cf().evaluate(() => { const s = window.__devtool_sketch; s.init(); s.state.strokeColor = '#fbbf24'; s.state.strokeWidth = 4; s.state.roughness = 0; s.setTool('rectangle'); });
await sleep(500);
const gap = 24, w = (todo.w - 2 * gap) / 3;
const drawn = [0, 1, 2].map((i) => ({x: todo.x + i * (w + gap) + 6, y: todo.y + 10, w: w - 12, h: todo.h - 20}));
for (const b of drawn) {
  const X = (x) => fb.x + x * zoom, Y = (y) => fb.y + y * zoom;
  await pg.mouse.move(X(b.x), Y(b.y)); await pg.mouse.down();
  await pg.mouse.move(X(b.x + b.w * 0.5), Y(b.y + b.h * 0.5), {steps: 6});
  await pg.mouse.move(X(b.x + b.w), Y(b.y + b.h), {steps: 6}); await pg.mouse.up();
  await sleep(200);
}
await cf().evaluate(() => window.__devtool_sketch.setTool('text'));
const labels = ['Fold One $289', 'Fold Pro $389 (featured)', 'Studio Kit $689'];
for (let i = 0; i < 3; i++) {
  await pg.mouse.click(fb.x + (drawn[i].x + 24) * zoom, fb.y + (drawn[i].y + 30) * zoom);
  await sleep(150); await pg.keyboard.type(labels[i], {delay: 10}); await pg.keyboard.press('Enter'); await sleep(150);
}
await sleep(400);
await pg.screenshot({path: path.join(appDir, 'shots', '02-design-mode-sketch-1920.png')});
const sk = await cf().evaluate(() => {
  const els = window.__devtool.sketch.toJSON().elements;
  return {rects: els.filter((e) => e.type === 'rectangle').map((e) => ({x: Math.round(Math.min(e.x, e.x + e.width)), y: Math.round(Math.min(e.y, e.y + e.height)), w: Math.round(Math.abs(e.width)), h: Math.round(Math.abs(e.height))})).sort((a, b) => a.x - b.x),
    texts: els.filter((e) => e.type === 'text').map((e) => e.text), sy: scrollY};
});
console.log('sketch:', JSON.stringify(sk));
await cf().evaluate(() => window.__devtool_sketch.close && window.__devtool_sketch.close());

// ---- the built tiers (stage 03), measured against the sketch ----
stage('03-sketch-pricing');
await load();
await cf().evaluate(() => document.querySelector('.tiers').scrollIntoView({block: 'center'}));
await sleep(500);
const tiers = await cf().evaluate(() => ({sy: scrollY, rects: [...document.querySelectorAll('.tier')].map((t) => { const r = t.getBoundingClientRect(); return {x: Math.round(r.x), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height), name: t.querySelector('h3').textContent}; })}));
console.log('tiers:', JSON.stringify(tiers));
await pg.screenshot({path: path.join(appDir, 'shots', '03-sketch-pricing-built-1920.png')});
await browser.close(); dc.end(); up.kill(); process.exit(0);
