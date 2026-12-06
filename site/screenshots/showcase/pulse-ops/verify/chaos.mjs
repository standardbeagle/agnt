// Pulse Ops chaos/incident verification. node sc-chaos.mjs <appDir> <upPort> <proxyPort> <stage,stage>
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium} from 'playwright';

const run = promisify(execFile);
const [appDir, upPort, proxyPort, stagesArg] = process.argv.slice(2);
const SOCK = process.env.AGNT_SOCKET;
const ID = 'sc-chaos-' + path.basename(appDir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (line, data) => { let out = line; if (data !== undefined) { const b = Buffer.from(JSON.stringify(data)).toString('base64'); out += ` -- ${b.length}\n${b}`; } return out + ';;\n'; };
function conn(sock) {
  const c = net.createConnection(sock); let buf = ''; const q = [];
  c.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf(';;')) >= 0) { const r = buf.slice(0, i).trim(); buf = buf.slice(i + 2); q.shift()?.(r); } });
  return {req: (l, d) => new Promise((res, rej) => { q.push((r) => (r.startsWith('ERR') ? rej(new Error(l + ': ' + r)) : res(r))); c.write(frame(l, d)); }), end: () => c.end()};
}
const read = async (code) => JSON.parse((await run('agnt', ['incidents', 'read', '--session', code, '--json'])).stdout);

process.on('uncaughtException', (e) => { console.error('FATAL', e.message); try { up.kill(); } catch {} process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('FATAL', e && e.message); try { up.kill(); } catch {} process.exit(1); });
const up = spawn('node', [path.join(appDir, 'upstream.mjs')], {env: {...process.env, PORT: upPort}, stdio: 'inherit'});
let code = null;
const w = spawn('agnt', ['incidents', 'watch', '--register'], {cwd: appDir, stdio: ['ignore', 'pipe', 'pipe']});
w.stdout.on('data', (d) => { for (const l of String(d).split('\n')) { try { const j = JSON.parse(l); if (j.type === 'session') code = j.session_code; else if (j.type) console.log('  [pushed]', l.slice(0, 220)); } catch { /* */ } } });
for (let i = 0; i < 80 && !code; i++) await sleep(100);
console.log('session', code);
const dc = conn(SOCK);
await dc.req(`SESSION ATTACH ${appDir}`);
await dc.req(`PROXY STOP ${ID}`).catch(() => {});
await dc.req(`PROXY START ${ID} http://127.0.0.1:${upPort} ${proxyPort}`, {path: appDir});
const chaos = (verb, data) => dc.req(`CHAOS ${verb} ${ID}`, data);
const fault = (on) => fetch(`http://127.0.0.1:${upPort}/api/_fault?on=${on ? 1 : 0}`, {method: 'POST'});

const browser = await chromium.launch({args: ['--no-sandbox']});
const pg = await (await browser.newContext({viewport: {width: 1920, height: 1080}})).newPage();
const cf = () => pg.frames().find((f) => f.name() === '__devtool_content_frame');
const shot = (n) => pg.screenshot({path: path.join(appDir, 'shots', n)});
const pageState = () => cf().evaluate(() => ({live: document.querySelector('#live')?.textContent.trim(), updated: document.querySelector('#updated')?.textContent || document.querySelector('#clock')?.textContent,
  stale: document.querySelectorAll('[data-state="stale"]').length || (document.body.dataset.link || '')}));
const cards = () => pg.evaluate(() => (window.__devtool_agentloop ? window.__devtool_agentloop.cards().map((c) => JSON.stringify(c).slice(0, 300)) : 'no agentloop'));

async function load() {
  await pg.goto(`http://127.0.0.1:${proxyPort}/`, {waitUntil: 'load'});
  for (let i = 0; i < 75 && !cf(); i++) await sleep(200);
  await cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 20000});
  await pg.waitForFunction(() => window.__devtool_indicator_internal && window.__devtool_indicator_internal.chaosRequest, undefined, {timeout: 10000});
  const sw = await pg.evaluate(() => new Promise((res) => window.__devtool_indicator_internal.chaosRequest('set_swallow_detect', {enabled: true}, (r, e) => res(e || (r && r.swallow_detect)))));
  console.log('  swallow detect:', sw);
  await sleep(2500);
}

for (const st of stagesArg.split(',')) {
  console.log('==== stage', st);
  const src = path.join(appDir, 'stages', st);
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(appDir, 'app', f));
  await load();
  await read(code).catch(() => {});
  console.log('  healthy:', JSON.stringify(await pageState()));
  await chaos('ADD-RULE', {chaos_rule: {id: 'fail-telemetry', type: 'http_error', enabled: true, url_pattern: '/api/telemetry', error_codes: [500], error_message: 'chaos: injected failure', probability: 1.0}});
  await chaos('ENABLE');
  await sleep(4500);
  console.log('  under chaos 500:', JSON.stringify(await pageState()));
  await shot(`${st}-chaos-1920.png`);
  await sleep(1500);
  const r = await read(code);
  const inc = (r.incidents || []).map((x) => `${x.source}: ${(x.summary || '').slice(0, 140)}`);
  console.log('  incidents:', inc.length, JSON.stringify(inc.slice(0, 6), null, 1));
  console.log('  cards:', JSON.stringify(await cards()));
  await chaos('CLEAR');
  for (let i = 0; i < 60; i++) { const ps = await pageState(); if (/RECOVER/i.test(ps.live) || (i > 15 && /LIVE/.test(ps.live))) break; await sleep(150); }
  await sleep(250);
  console.log('  chaos cleared:', JSON.stringify(await pageState()));
  await shot(`${st}-recovered-1920.png`);
  await sleep(3000);
  await read(code).catch(() => {});
  // A REAL upstream outage (503 from the dev server, not chaos).
  await fault(true);
  let seen503 = null;
  for (let i = 0; i < 60 && !seen503; i++) { const cs = await cards(); if (Array.isArray(cs)) seen503 = cs.find((c) => c.includes('503')); await sleep(250); }
  console.log('  real 503:', JSON.stringify(await pageState()));
  console.log('  503 card:', seen503 || 'none within 15s', '| all cards:', JSON.stringify(await cards()).slice(0, 600));
  await shot(`${st}-outage-1920.png`);
  await fault(false);
  let shotDone = false;
  for (let i = 0; i < 40; i++) {
    const cs = await cards();
    if (Array.isArray(cs) && cs.some((c) => c.includes('"fixed":true'))) { console.log('  VERIFIED FIXED card:', cs.find((c) => c.includes('"fixed":true'))); if (!shotDone) { await sleep(400); await shot(`${st}-verified-1920.png`); shotDone = true; } break; }
    await sleep(250);
  }
  console.log('  fault off:', JSON.stringify(await pageState()));
}
await browser.close(); dc.end(); w.kill(); up.kill(); process.exit(0);
