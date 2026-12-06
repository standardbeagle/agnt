// Showcase measurement harness (runs on build3 from agnt-demos/site/screenshots).
// node sc-harness.mjs <appDir> <upPort> <proxyPort> <stage,stage,...> [--shots] [--mobile=stage,stage]
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';

const [appDir, upPort, proxyPort, stagesArg, ...rest] = process.argv.slice(2);
const SHOTS = rest.includes('--shots');
const mobileArg = (rest.find((a) => a.startsWith('--mobile=')) || '--mobile=').slice(9).split(',').filter(Boolean);
const drawerArg = (rest.find((a) => a.startsWith('--click=')) || '--click=').slice(8).split(',').filter(Boolean);
const extra = (rest.find((a) => a.startsWith('--eval=')) || '').slice(7);
const SOCK = process.env.AGNT_SOCKET;
const ID = 'sc-' + path.basename(appDir);

const frame = (line, data) => { let out = line; if (data !== undefined) { const b = Buffer.from(JSON.stringify(data)).toString('base64'); out += ` -- ${b.length}\n${b}`; } return out + ';;\n'; };
function conn(sock) {
  const c = net.createConnection(sock); let buf = ''; const q = [];
  c.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf(';;')) >= 0) { const r = buf.slice(0, i).trim(); buf = buf.slice(i + 2); q.shift()?.(r); } });
  return {req: (l, d) => new Promise((res, rej) => { q.push((r) => (r.startsWith('ERR') ? rej(new Error(l + ': ' + r)) : res(r))); c.write(frame(l, d)); }), end: () => c.end()};
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.on('uncaughtException', (e) => { console.error('FATAL', e.message); try { up.kill(); } catch {} process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('FATAL', e && e.message); try { up.kill(); } catch {} process.exit(1); });
const up = spawn('node', [path.join(appDir, 'upstream.mjs')], {env: {...process.env, PORT: upPort}, stdio: 'inherit'});
await sleep(600);
const dc = conn(SOCK);
await dc.req(`SESSION ATTACH ${appDir}`).catch(() => {});
await dc.req(`PROXY STOP ${ID}`).catch(() => {});
await dc.req(`PROXY START ${ID} http://127.0.0.1:${upPort} ${proxyPort}`, {path: appDir});

const browser = await chromium.launch({args: ['--no-sandbox']});
const ctx = await browser.newContext({viewport: {width: 1920, height: 1080}});
const pg = await ctx.newPage();
pg.on('pageerror', (e) => console.log('  pageerror:', e.message));
const cf = () => pg.frames().find((f) => f.name() === '__devtool_content_frame');
const raw = await browser.newContext({viewport: {width: 1920, height: 1080}});
const rp = await raw.newPage();
const mob = await browser.newContext({viewport: {width: 390, height: 844}, deviceScaleFactor: 2, isMobile: true, hasTouch: true});
const mp = await mob.newPage();

async function loadProxy() {
  await pg.goto(`http://127.0.0.1:${proxyPort}/`, {waitUntil: 'load'});
  for (let i = 0; i < 75 && !cf(); i++) await sleep(200);
  await cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 20000});
}

const out = {};
for (const st of stagesArg.split(',')) {
  const src = path.join(appDir, 'stages', st);
  for (const f of fs.readdirSync(src)) if (fs.statSync(path.join(src, f)).isFile()) fs.copyFileSync(path.join(src, f), path.join(appDir, 'app', f));
  await loadProxy();
  await sleep(3500);
  const c = cf();
  const m = {};
  m.diagnose = await c.evaluate(() => { const r = window.__devtool.diagnoseLayoutIssues(); return {count: r.count, by: r.by_check, f: r.findings.map((x) => `${x.check} ${x.selector} <- ${x.cause} ${x.cause_property}`)}; });
  m.design = await c.evaluate(async () => { const r = await window.__devtool.audit.auditDesign(); return {score: r.score, grade: r.grade, stats: r.stats, types: Object.fromEntries(Object.entries(r.findingsByType || {}).map(([k, v]) => [k, v.length])), details: Object.entries(r.findingsByType || {}).flatMap(([k, v]) => v.slice(0, 4).map((f) => k + ' | ' + (f.selector || '').slice(-50) + ' | ' + (f.message || f.detail || f.snippet || '').slice(0, 110)))}; }).catch((e) => ({err: e.message}));
  m.a11y = await c.evaluate(async () => { const r = await window.__devtool.auditAccessibility({mode: 'standard', detailLevel: 'summary'}); return {score: r.score, grade: r.grade, stats: r.stats}; }).catch((e) => ({err: e.message}));
  m.css = await c.evaluate(() => { const r = window.__devtool.auditCSS({detailLevel: 'summary'}); return {score: r.score, grade: r.grade, summary: r.summary}; }).catch((e) => ({err: e.message}));
  m.perf = await c.evaluate(() => { const r = window.__devtool.auditPerformance({detailLevel: 'full'}); const j = JSON.stringify(r); const m = j.match(/"cls":\{[^}]*\}/); return {cls: m ? m[0] : null, score: r.score}; }).catch((e) => ({err: e.message}));
  if (extra) m.extra = await c.evaluate(extra).catch((e) => ({err: e.message}));
  // responsive mode at 390
  m.responsive = await pg.evaluate(async () => {
    const R = window.__devtool.responsive; R.open(); R.setWidth(390);
    await new Promise((r) => setTimeout(r, 2500));
    const s = R.getState(); R.close();
    return {pageWidth: s.pageWidth, viewport: s.viewportWidth, overflow: s.overflow, headline: s.headline,
      causes: (s.causes || []).map((x) => x.selector + ' — ' + (x.reason || x.property || x.kind || x.label || '')).slice(0, 8),
      critical: (s.shifts || []).filter((x) => x.severity === 'critical').length};
  }).catch((e) => ({err: e.message}));
  out[st] = m;
  console.log('== ' + st + '\n' + JSON.stringify(m, null, 1));
  if (SHOTS) {
    await rp.goto(`http://127.0.0.1:${upPort}/`, {waitUntil: 'load'}); await sleep(3800);
    await rp.screenshot({path: path.join(appDir, 'shots', `${st}-1920.png`)});
    if (rest.includes('--full')) await rp.screenshot({path: path.join(appDir, 'shots', `${st}-full.png`), fullPage: true});
    for (const spec of drawerArg) { const [s2, sel, name] = spec.split(':'); if (s2 !== st) continue;
      await rp.click(sel); await sleep(700); await rp.screenshot({path: path.join(appDir, 'shots', `${st}-${name}-1920.png`)}); await rp.reload(); await sleep(3500); }
    if (mobileArg.includes(st)) {
      await mp.goto(`http://127.0.0.1:${upPort}/`, {waitUntil: 'load'}); await sleep(3800);
      await mp.screenshot({path: path.join(appDir, 'shots', `${st}-390.png`)});
    }
  }
}
fs.writeFileSync(path.join(appDir, 'measure.json'), JSON.stringify(out, null, 1));
await browser.close(); dc.end(); up.kill(); process.exit(0);
