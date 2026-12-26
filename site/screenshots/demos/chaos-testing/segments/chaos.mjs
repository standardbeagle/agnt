// "It said LIVE." (v12, Pulse Ops). Context first, then agnt's chaos mode is
// switched on during the take: a real CHAOS rule on the demo proxy (the daemon command behind the MCP `proxy {action:"chaos"}`
// tool) fails every /api/telemetry call with a 500, and the Kestrel Grid
// console keeps its frozen charts under a green LIVE and an "updated" stamp
// that ticks every second. agnt's swallowed-error detector (the Chaos panel's
// "Detect swallowed errors" switch) files a chaos_swallowed_error incident;
// its own card says what failed and that the page showed nothing. The AI
// session is pushed the incident and pulls it (card: Received), applies the
// showcase's real 02-resilience edit (status check, console.error, backoff,
// link states), reloads over the proxy (Working), and under the same chaos the
// page now says RECONNECTING: agnt sees the page report the injected fault
// and the SAME card turns verified. Chaos off: the page's own retry recovers.
// Every count on screen is the product's own.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {daemonConn, streamLines, incidentsRead, waitFor, camAll, camReset} from './session.mjs';
import {APP, SHOWCASE, resetApp} from '../upstream.mjs';

const {BEATS} = await import(path.join(SHOWCASE, 'beats.mjs'));
const FIX = BEATS.find((b) => b.id === '02-resilience');
const CARD = '#__devtool-agentloop .__dtal-card';
const HUD = '#__devtool-chaos-hud';
const RULE = {id: 'fail-telemetry', type: 'http_error', enabled: true, url_pattern: '/api/telemetry',
  error_codes: [500], error_message: 'chaos: injected failure', probability: 1.0};

const LANE = 640;
const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 18}); };
const cards = (d) => d.page.evaluate(() => (window.__devtool_agentloop ? window.__devtool_agentloop.cards() : []));
const waitAsync = async (pred, ms, step = 120) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await pred(); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return pred();
};
const pill = (d) => d.cf().evaluate(() => document.getElementById('live').textContent.trim());
const ready = (d) => d.cf().waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected() &&
  /\d/.test(document.getElementById('updated').textContent), undefined, {timeout: 15000});
const union = (rs) => {
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y));
  return {x, y, width: Math.max(...rs.map((r) => r.x + r.width)) - x, height: Math.max(...rs.map((r) => r.y + r.height)) - y};
};

export async function setup(d) {
  resetApp();
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const st = {code: null, digests: []};
  st.watch = streamLines(['incidents', 'watch', '--register'], {cwd: path.dirname(APP), onLine: (l) => {
    try {
      const j = JSON.parse(l);
      if (j.type === 'session') st.code = j.session_code;
      else { st.digests.push(j); console.log('  [pushed]', l.slice(0, 240)); }
    } catch { /* */ }
  }});
  await waitFor(() => st.code, 8000);
  if (!st.code) throw new Error('incidents watch --register never named a session');
  st.conn = daemonConn(sock);
  await st.conn.req(`SESSION ATTACH ${path.dirname(APP)}`);
  const {PROXY_ID, PROXY_PORT, UPSTREAM_PORT} = d.env;
  await st.conn.req(`PROXY STOP ${PROXY_ID}`).catch(() => {});
  await st.conn.req(`PROXY START ${PROXY_ID} http://127.0.0.1:${UPSTREAM_PORT} ${PROXY_PORT}`, {path: path.dirname(APP)});
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForSelector('#live', {timeout: 15000});
  await ready(d);
  await d.page.waitForFunction(() => window.__devtool_indicator_internal && window.__devtool_indicator_internal.chaosRequest, undefined, {timeout: 10000});
  const sw = await d.page.evaluate(() => new Promise((res) => window.__devtool_indicator_internal.chaosRequest('set_swallow_detect', {enabled: true}, (r, e) => res(e || (r && r.swallow_detect)))));
  if (sw !== true) throw new Error('swallow detect not enabled: ' + sw);
  await d.sleep(2500);
  await incidentsRead(st.code).catch(() => {});   // start from an empty inbox
  st.digests.length = 0;
  // Chaos is switched on during the take, as agnt's chaos mode is named.
  st.chaos = (verb, data) => st.conn.req(`CHAOS ${verb} ${PROXY_ID}`, data);
  await st.chaos('CLEAR').catch(() => {});
  await d.moveTo(1500, 760, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  const cf = d.cf();
  try {
    await d.page.evaluate(() => {
      // agnt's own card stays off camera until the voice names it.
      const s = document.createElement('style');
      s.id = 'film-hide-cards';
      s.textContent = '#__devtool-agentloop{visibility:hidden}';
      window.__devtoolGetMountRoot().appendChild(s);
    });
    // 0s — context first (this video is often seen alone), on a slow drift.
    const vo0 = d.say('n0', {wait: false});
    await d.push('.charts', {scale: 1.1, ms: 2600});
    await vo0;

    // agnt, named in plain words, then its chaos mode breaks the network.
    const vo1 = d.say('n1', {wait: false});
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
    await vo1;
    const vo1b = d.say('n1b', {wait: false});
    await d.sleep(4500); // the voice: "agnt can make any of them fail"
    await st.chaos('ADD-RULE', {chaos_rule: RULE});
    await st.chaos('ENABLE');
    await d.badge('chaos mode', 'HTTP 500 on every /api/telemetry request', {tone: 'bad', mode: 'stamp', at: 'bottom', holdMs: 4200});
    await vo1b;

    // The lie: every telemetry call fails, the pill says LIVE and the stamp
    // keeps ticking. What the viewer sees, then what it should say.
    if ((await pill(d)) !== '● LIVE') throw new Error('expected the broken page to say LIVE, got ' + await pill(d));
    d.beat('lie');
    const vo1c = d.say('n1c', {wait: false});
    await d.focus('.top-right', {scale: 1.8, ms: 1700});
    await d.label('#live', 'still says LIVE · data frozen', {tone: 'bad'});
    await vo1c;
    const vo1d = d.say('n1d', {wait: false});
    await d.label('#live', 'should say: reconnecting', {tone: 'warn', only: true});
    await vo1d;
    await d.clearLabels();
    await d.unfocus({ms: 700});
    const c0 = await waitAsync(async () => (await cards(d)).find((c) => c.kind === 'swallowed'), 8000);
    if (!c0) throw new Error('no swallowed-error card: ' + JSON.stringify(await cards(d)));
    console.log('  swallowed card:', JSON.stringify(c0));
    st.before = await d.snapshot();

    // agnt's own card: what failed, and that the page said nothing.
    await d.page.evaluate(() => window.__devtoolGetMountRoot().querySelector('#film-hide-cards')?.remove());
    d.beat('card');
    const vo2 = d.say('n2', {wait: false});
    await d.moveTo(420, 620, {ms: 300}); // off the card's text
    await camAll(d, CARD, {scale: 1.4, ms: 650});
    await vo2;
    await camReset(d, {ms: 450});

    // The handoff: pushed, pulled; the code that swallowed it.
    const digest = await waitFor(() => st.digests.find((x) => x.type === 'incident_digest'), 6000);
    if (!digest) throw new Error('no digest pushed to the session');
    console.log('  digest:', digest.message, JSON.stringify(digest.payload?.summary));
    await d.lane(LANE, {ms: 600});
    d.sfx('tick');
    d.beat('pushed');
    const vo3 = d.say('n3', {wait: false});
    await show(d, {t: 'warn', s: 'pushed by agnt → ' + digest.message.replace(/^\[agnt\]\s*/, '').replace(/ · pull:.*$/, '')});
    await d.sleep(1100);
    const inbox = await incidentsRead(st.code);
    const sw = (inbox.incidents || []).filter((x) => x.source === 'chaos_swallowed_error');
    if (!sw.length) throw new Error('inbox has no chaos_swallowed_error: ' + JSON.stringify(inbox).slice(0, 400));
    await show(d, {t: 'call', s: 'agnt incidents read'}, {t: 'err', s: sw[0].summary.replace(/ — possible.*$/, '').slice(0, 120)});
    await d.sleep(600);
    const src = fs.readFileSync(path.join(APP, 'app.js'), 'utf8').split('\n');
    const at = src.findIndex((l) => l.includes('// transient'));
    if (at < 0) throw new Error('the empty catch is not in app.js');
    await show(d, {t: 'call', s: `Read app.js:${at}`},
      {t: 'out', s: `${at}  } catch (e) {`}, {t: 'out', s: `${at + 1}    // transient — the next poll will catch up`},
      {t: 'out', s: `${at + 2}  }`}, {t: 'out', s: `${at + 3}  $('#updated').textContent = 'updated ' + …`});
    await vo3;

    // The fix: the showcase's real resilience edit, then a reload over the proxy.
    d.beat('fix');
    const vo4 = d.say('n4', {wait: false});
    for (const [file, a, b] of FIX.edits) {
      const p = path.join(APP, file);
      const s = fs.readFileSync(p, 'utf8');
      if (s.split(a).length !== 2) throw new Error(`fix anchor not unique in ${file}`);
      fs.writeFileSync(p, s.replace(a, b));
    }
    const js = fs.readFileSync(path.join(APP, 'app.js'), 'utf8');
    for (const must of ['if (!r.ok) throw', 'console.error(`telemetry fetch failed', 'setLink(\'stale\')', 'setTimeout(poll, wait)']) {
      if (!js.includes(must)) throw new Error('the edit did not land: ' + must);
    }
    await show(d, {t: 'call', s: 'Edit app.js, styles.css'},
      {t: 'ok', s: '+ if (!r.ok) throw new Error(`HTTP ${r.status} …`)'},
      {t: 'ok', s: '+ console.error(`telemetry fetch failed …`)'},
      {t: 'ok', s: "+ setLink('stale'); retry in 1, 2, 4, 8 s"},
      {t: 'err', s: '- "updated" stamped on failure too'});
    await vo4;
    const vo4b = d.say('n4b', {wait: false});
    await show(d, {t: 'call', s: 'reload the page'});
    await d.agentExec('location.reload()');
    await d.moveTo(760, 620, {ms: 400});
    await d.sleep(300);
    await cf.waitForSelector('#live', {timeout: 15000});
    await d.cf().waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
    // Drain what the OLD page load raised before the reload (the swallowed
    // incident keeps counting until then), so the check below sees only the
    // fixed page.
    const drained = await incidentsRead(st.code);
    console.log('  drained at reload:', (drained.incidents || []).map((x) => x.source + ' ×' + (x.count || 1)).join(', '));
    await vo4b;

    // Same chaos, honest page; the same card verifies.
    const stale = await waitAsync(async () => /RECONNECTING/.test(await pill(d)), 6000);
    if (!stale) throw new Error('the fixed page never said RECONNECTING under chaos: ' + await pill(d));
    d.beat('honest');
    const vo5 = d.say('n5', {wait: false});
    await d.focus('.top-right', {scale: 1.6, ms: 600});
    const rep = await waitAsync(async () => (await cards(d)).find((c) => c.reported), 7000);
    console.log('  cards after fix:', JSON.stringify(await cards(d)));
    if (!rep) throw new Error('agnt never saw the page report the injected failure');
    await d.unfocus({ms: 500});
    d.sfx('chime');
    await camAll(d, CARD, {scale: 1.3, ms: 600});
    const r2 = await incidentsRead(st.code);
    console.log('  inbox after fix:', JSON.stringify((r2.incidents || []).map((x) => [x.source, (x.summary || '').slice(0, 90)])));
    const again = (r2.incidents || []).filter((x) => x.source === 'chaos_swallowed_error').length;
    if (again) throw new Error('expected no new swallowed errors after the fix; got ' + again);
    await show(d, {t: 'call', s: 'agnt incidents read'}, {t: 'ok', s: 'no new swallowed errors'});
    await vo5;
    await camReset(d, {ms: 400});

    // Before and after, under the same fault: the status line and the charts.
    await d.unhud();
    await d.lane(0, {ms: 600});
    const box = union([await d.box('#t-renew'), await d.box('#t-lat'), await d.box('.top-right')]);
    await d.compare(st.before, null, {labels: ['BEFORE · 500s · "LIVE"', 'AFTER · same 500s · "RECONNECTING"'], subject: box, pad: 28});
    d.beat('compare');
    await d.say('n6');
    await d.uncompare();
    await d.focus('.top-right', {scale: 1.7, ms: 350});
    // Chaos off; the page's own backoff retry recovers (RECOVERED holds 2.4s,
    // then LIVE), on camera. A page-side observer records it.
    await cf.evaluate(() => {
      window.__sawRecovered = false;
      new MutationObserver(() => { if (/RECOVERED/.test(document.getElementById('live').textContent)) window.__sawRecovered = true; })
        .observe(document.getElementById('live'), {childList: true, characterData: true, subtree: true});
    });
    const vo6b = d.say('n6b', {wait: false});
    await d.sleep(1200); // the voice: "switch the chaos off"
    await st.chaos('CLEAR');
    const rec = await waitAsync(() => cf.evaluate(() => window.__sawRecovered), 12000, 80);
    if (!rec) throw new Error('the page never said RECOVERED after chaos off: ' + await pill(d));
    console.log('  pill at recovery:', await pill(d));
    d.beat('recovered');
    await vo6b;
    await d.say('n7');
    // The tagline's first words land on the last shot; the cut to the card is
    // the pause before "do."
    const vo8 = d.say('n8a', {wait: false, breathMs: 0});
    await d.unfocus({ms: 2400});
    await vo8;
    d.mark('tagline');
    await d.sleep(700);
  } finally {
    await st.chaos('CLEAR').catch(() => {});
    st.watch?.kill();
    st.conn?.end();
  }
}
