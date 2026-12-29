// "Record once. Replay offline." (replay-testing, Pro). Fernway's checkout is
// recorded once through agnt's proxy with the real `replaytest` MCP tool
// (licence gate included), called through `agnt mcp`. compare then runs the
// flow live and from the recording; the backend and the rates service are
// stopped for real and the replay still passes; a scripted edit to the
// working copy (the AI's refactor) breaks the shipping price and the replay
// fails on the page error; the fix makes it pass again. Every number on
// screen is read from the tool's own output, and the take throws when a claim
// the narration makes does not hold: both lanes pass, replay is faster, the
// page really cannot load with the backend down, the backend-less replay
// passes, the regression fails on a page error, the fix passes.
// The waits for compare and the three replays are cut with keep ranges.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnGroup} from '../../../engine/lib/procs.mjs';
import {APP, PORTS, resetApp} from '../upstream.mjs';
import {startMCP} from './mcp.mjs';
import {fitWords} from '../../../engine/lib/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEMO = path.resolve(here, '..');
const PROJECT = path.join(DEMO, 'out', '.work', 'project');
const LANE = 700;
const SCENARIO = 'checkout';
const sec = (ms) => (ms / 1000).toFixed(1) + ' s';

const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 15}); };

async function up(port, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { await fetch(`http://127.0.0.1:${port}/`); return; } catch { await new Promise((r) => setTimeout(r, 150)); }
  }
  throw new Error(`server on ${port} never answered`);
}

const checkoutReady = (d) => d.cf().waitForFunction(() => document.querySelectorAll('#cart li').length === 3 &&
  document.querySelector('[data-testid="ship-express"]'), undefined, {timeout: 15000});
const confirmReady = (d) => d.cf().waitForFunction(() => /^Order #\d+ confirmed$/.test(document.querySelector('#title')?.textContent || '') &&
  !document.querySelector('#receipt[aria-busy]'), undefined, {timeout: 15000});

async function rt(st, args, ms) {
  const r = await st.mcp.call('replaytest', {directory: PROJECT, ...args}, ms);
  console.log(`  replaytest ${args.action}: ${r.isError ? 'ERROR ' : ''}${r.text.slice(0, 600).replace(/\n/g, '\n    ')}`);
  return r;
}

// replay runs the scenario with no proxy and returns {passed, ms, failures}:
// page errors (the report's crashes) first, then the seed's failed steps.
async function replay(st) {
  const r = await rt(st, {action: 'replay', name: SCENARIO}, 120000);
  if (r.isError) throw new Error('replay could not run: ' + r.text);
  const rep = JSON.parse(r.structured.report);
  const seed = rep.seeds[0];
  const crashes = (rep.crashes || []).map((c) => c.error);
  return {passed: !!r.structured.success && seed.passed, ms: seed.duration_ms, failures: [...crashes, ...(seed.failures || [])], text: r.text};
}

export async function setup(d) {
  resetApp();
  fs.rmSync(PROJECT, {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  const backend = spawnGroup('node', [path.join(DEMO, 'backend.mjs')], {tag: 'backend', env: {PORT: String(PORTS.backend)}});
  const rates = spawnGroup('node', [path.join(DEMO, 'rates.mjs')], {tag: 'rates', env: {PORT: String(PORTS.rates)}});
  await up(PORTS.backend);
  await up(PORTS.rates);
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  await d.goto(new URL('checkout', d.env.PROXY_URL).href);
  await checkoutReady(d);
  await d.cf().waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.moveTo(1500, 760, {ms: 0});
  return {mcp, backend, rates};
}

export default async function run(d) {
  const st = d.prep;
  try {
    // 0s: context first, on a slow drift.
    const vo0 = d.say('n0', {wait: false});
    await d.push('#order', {scale: 1.06, ms: 3000, frame: 'content'});
    await d.sleep(3900);
    await d.label('#rates', 'shipping-rates service · another origin', {tone: 'info', frame: 'content', side: 'bottom'});
    await vo0;
    await d.say('n0b');
    await d.clearLabels();

    // agnt, in plain words; replay testing starts recording.
    const vo1 = d.say('n1', {wait: false});
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
    await vo1;
    d.beat('record');
    const vo1b = d.say('n1b', {wait: false});
    const rec = await rt(st, {action: 'record', name: SCENARIO, proxy_id: d.env.PROXY_ID});
    if (rec.isError) throw new Error('record failed: ' + rec.text);
    if (!/calls to other origins are captured/.test(rec.text)) throw new Error('record did not switch on cross-origin capture: ' + rec.text);
    // The page loaded before record; load it again so the run starts at its
    // first request (the cross-origin capture switch survives the reload).
    await d.goto(new URL('checkout', d.env.PROXY_URL).href);
    await checkoutReady(d);
    await d.badge('replay testing · Pro', 'recording one real run', {mode: 'stamp', at: 'bottom', holdMs: 4200});
    await vo1b;

    // The run itself: the shop's own controls.
    d.beat('walk');
    const vo2 = d.say('n2', {wait: false});
    await d.sleep(1500);
    await d.click('[data-testid="ship-express"]', {frame: 'content'});
    await d.cf().waitForFunction(() => document.querySelector('#total').textContent.startsWith('$'), undefined, {timeout: 5000});
    await d.sleep(900);
    await d.click('[data-testid="place-order"]', {frame: 'content'});
    await confirmReady(d);
    await vo2;

    const stop = await rt(st, {action: 'stop', name: SCENARIO});
    if (stop.isError) throw new Error('stop failed: ' + stop.text);
    const s = stop.structured.recorded;
    const steps = Number((/with (\d+) step/.exec(stop.text) || [])[1] || 0);
    if (steps < 2) throw new Error('expected at least 2 recorded steps: ' + stop.text);
    if (s.documents !== 2) throw new Error('expected 2 pages recorded: ' + stop.text);
    if (s.external !== 1) throw new Error('expected the rates call from the other origin: ' + stop.text);
    const api = s.same_origin - s.documents;
    if (api !== 3) throw new Error('expected 3 API calls (cart, order, order detail): ' + stop.text);

    await d.lane(LANE, {ms: 600});
    d.beat('saved');
    const vo3 = d.say('n3', {wait: false});
    await show(d, {t: 'call', s: `replaytest record · ${SCENARIO}`},
      {t: 'call', s: `replaytest stop · ${SCENARIO}`},
      {t: 'out', s: `.agnt/replaytests/${SCENARIO}.json`});
    await d.sleep(3000);
    await show(d, {t: 'ok', s: `${steps} steps · ${s.documents} pages · ${api} API calls`},
      {t: 'ok', s: `${s.external} call to the rates service (other origin)`});
    await vo3;

    // Compare: live and replay, interleaved, three runs each.
    d.beat('compare');
    const vo4 = d.say('n4', {wait: false});
    await d.sleep(1500);
    await show(d, {t: 'call', s: `replaytest compare · ${SCENARIO} · runs 3`});
    const cmpP = rt(st, {action: 'compare', name: SCENARIO, runs: 3}, 300000);
    await vo4;
    d.mark('cmp-a');
    const cmp = await cmpP;
    d.mark('cmp-b');
    if (cmp.isError) throw new Error('compare failed: ' + cmp.text);
    const c = cmp.structured.comparison;
    if (c.no_valid_comparison) throw new Error(c.no_valid_comparison);
    if (c.live.passes !== 3 || c.replay.passes !== 3) throw new Error(`expected both lanes 3/3: live ${c.live.passes}, replay ${c.replay.passes}`);
    if (!(c.speedup >= 1.5)) throw new Error('expected replay at least 1.5x faster by median, got ' + c.speedup);
    d.beat('faster');
    const vo4b = d.say('n4b', {wait: false});
    await show(d, {t: 'out', s: `live    median ${sec(c.live.median_ms)} · ${c.live.passes}/3 passed`},
      {t: 'ok', s: `replay  median ${sec(c.replay.median_ms)} · ${c.replay.passes}/3 passed`});
    await d.badge(`${c.speedup.toFixed(1)}× faster`, `replay ${sec(c.replay.median_ms)} · live ${sec(c.live.median_ms)} · median of 3`, {tone: 'good', mode: 'stamp', at: 'middle', holdMs: 3000});
    await vo4b;

    // Backend and rates service down, for real; the live page breaks.
    d.beat('down');
    const vo5 = d.say('n5', {wait: false});
    await st.backend.stop();
    await st.rates.stop();
    for (const p of [PORTS.backend, PORTS.rates]) {
      const alive = await fetch(`http://127.0.0.1:${p}/`).then(() => true, () => false);
      if (alive) throw new Error(`server on ${p} is still up`);
    }
    await show(d, {t: 'call', s: 'both servers switched off'}, {t: 'err', s: 'backend :8122 stopped'}, {t: 'err', s: 'rates service :8123 stopped'});
    await d.goto(new URL('checkout', d.env.PROXY_URL).href);
    await d.lane(LANE, {ms: 0}); // the new page starts at full width, under the lane
    await show(d);
    await d.cf().waitForFunction(() => !document.querySelector('#banner').hidden, undefined, {timeout: 10000});
    const banner = await d.cf().evaluate(() => document.querySelector('#banner').textContent);
    if (!/502/.test(banner)) throw new Error('expected the live page to fail with a 502: ' + banner);
    await d.label('#banner', 'live page · backend down', {tone: 'bad', frame: 'content', side: 'bottom'});
    await vo5;
    const vo5b = d.say('n5b', {wait: false});

    // The replay, with nothing behind the front end.
    await show(d, {t: 'call', s: `replaytest replay · ${SCENARIO}`});
    const r1P = replay(st);
    await vo5b;
    d.mark('rp1-a');
    const r1 = await r1P;
    d.mark('rp1-b');
    if (!r1.passed) throw new Error('backend-less replay did not pass: ' + r1.text);
    d.beat('replay');
    const vo6 = d.say('n6', {wait: false});
    await show(d, {t: 'ok', s: `PASSED in ${sec(r1.ms)} · no backend running`});
    await d.badge('replay · passed', `${sec(r1.ms)} · backend and rates service down`, {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 3000});
    await vo6;
    await d.clearLabels();

    // The regression: a real edit to the page's script.
    d.beat('regress');
    const vo7 = d.say('n7', {wait: false});
    const file = path.join(APP, 'app.js');
    const good = fs.readFileSync(file, 'utf8');
    const was = '  return opt.price_cents;';
    const bad = '  return opt.price.cents;';
    if (!good.includes(was)) throw new Error('app.js does not hold the line the refactor changes');
    await d.sleep(3400);
    fs.writeFileSync(file, good.replace(was, bad));
    await show(d, {t: 'call', s: 'Edit app.js · shippingCents()'}, {t: 'del', s: was.trim()}, {t: 'add', s: bad.trim()});
    await d.sleep(3400);
    await show(d, {t: 'call', s: `replaytest replay · ${SCENARIO}`});
    const r2P = replay(st);
    await vo7;
    d.mark('rp2-a');
    const r2 = await r2P;
    d.mark('rp2-b');
    if (r2.passed) throw new Error('the broken refactor passed replay: ' + r2.text);
    const pageErr = r2.failures.find((f) => /Uncaught TypeError/.test(f) && /cents/.test(f));
    if (!pageErr) throw new Error('the regression replay did not fail on the page error: ' + r2.failures.join(' | '));
    const why = (/(TypeError: .*?\(reading '[^']+'\))/.exec(pageErr) || [pageErr])[1] || pageErr;
    d.beat('failed');
    const vo7b = d.say('n7b', {wait: false});
    await show(d, {t: 'err', s: 'FAILED · page error on picking Express'}, {t: 'err', s: fitWords(why, 80)});
    await d.badge('replay · failed', fitWords(why, 64), {tone: 'bad', mode: 'stamp', at: 'bottom', holdMs: 3000});
    await vo7b;

    // The fix.
    d.beat('fixed');
    const vo8 = d.say('n8', {wait: false});
    fs.writeFileSync(file, good);
    await show(d, {t: 'call', s: 'Edit app.js · shippingCents()'}, {t: 'del', s: bad.trim()}, {t: 'add', s: was.trim()},
      {t: 'call', s: `replaytest replay · ${SCENARIO}`});
    const r3P = replay(st);
    await vo8;
    d.mark('rp3-a');
    const r3 = await r3P;
    d.mark('rp3-b');
    if (!r3.passed) throw new Error('the fixed code did not pass replay: ' + r3.text);
    d.beat('passed');
    d.sfx('chime');
    const vo8b = d.say('n8b', {wait: false});
    await show(d, {t: 'ok', s: `PASSED in ${sec(r3.ms)}`});
    await d.badge('replay · passed', `${sec(r3.ms)} · still no backend`, {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 2400});
    await vo8b;

    // Tagline: first words on the last shot; the cut is the pause before "backend."
    const vo9 = d.say('n9a', {wait: false, breathMs: 0});
    await d.push('#order', {scale: 1.05, ms: 2200, frame: 'content'});
    await vo9;
    d.mark('tagline');
    await d.sleep(700);
  } finally {
    st.mcp?.close();
  }
}
