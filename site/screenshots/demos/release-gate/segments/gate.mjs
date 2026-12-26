// "Check the fix. Then check everything." agnt's release gate on a synthetic
// yoga-studio class schedule. One take against the real agnt stack: the
// scripted AI calls the shipped MCP tools through a real `agnt mcp` server
// (the process Claude Code launches) — release_qa, verify_change — in a
// session that `agnt incidents watch --register` owns for the project, so the
// findings release_qa records are the ones verify_change rechecks.
//
// The page is held at a phone width in agnt's responsive mode while the AI
// edits the working copy's CSS, so what the viewer sees is what the audit
// measured. Every number on screen is read live, from the tools' structured
// output or from the page itself; the take throws when a proof the narration
// states does not hold.
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {PROJECT, resetWorkCopy} from '../upstream.mjs';
import {FIX1, FIX2, applyEdits} from '../edits.mjs';
import {startMCP} from '../../replay-testing/segments/mcp.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const LANE = 640;
const PHONE = 375;

// The session agnt keeps for the project directory; agnt mcp attaches to it.
const registerSession = () => new Promise((resolve, reject) => {
  const watch = spawn('agnt', ['incidents', 'watch', '--register'], {cwd: PROJECT, stdio: ['ignore', 'pipe', 'pipe']});
  let buf = '';
  const t = setTimeout(() => reject(new Error('incidents watch --register printed no session line')), 15000);
  watch.on('exit', (code) => reject(new Error('incidents watch exited ' + code)));
  watch.stdout.on('data', (d) => {
    buf += d;
    const line = buf.split('\n')[0];
    if (!buf.includes('\n')) return;
    clearTimeout(t);
    let msg;
    try { msg = JSON.parse(line); } catch { return reject(new Error('unexpected first line: ' + line)); }
    if (msg.type !== 'session' || !msg.session_code) return reject(new Error('no session in first line: ' + line));
    resolve({watch, code: msg.session_code});
  });
});

const ready = () => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected() &&
  document.getElementById('classes'));

// What the viewer sees, measured in the framed page at its current width.
const measure = (d) => d.cf().evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const r = (s) => document.querySelector(s).getBoundingClientRect();
  const p = r('#promo'), c = r('#consent'), m = r('.consent-msg');
  return {vw, vh, promoOver: Math.round(p.right - vw), consentPct: Math.round(100 * c.height / vh),
    msgOver: Math.round(m.right - vw)};
});

// Reload the framed page through the proxy (real PROXY EXEC) and wait for it.
const reload = async (d) => {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(450);
  await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
  await hideButton(d); // the reload brought it back
  await d.sleep(300);
};

// Responsive mode stacks its framed page above the engine's label layer;
// lift the labels to just under responsive mode's own annotations.
const label = async (d, sel, text, opts) => {
  await d.label(sel, text, opts);
  await d.page.evaluate(() => { const l = document.getElementById('__agnt_stage_labels'); if (l) l.style.zIndex = '2147483639'; });
};

const short = (sel) => sel.replace(/^aside\[aria-label="Cookie notice"\]$/, 'aside (cookie notice)');

export async function setup(d) {
  resetWorkCopy();
  fs.rmSync(PROJECT, {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  const session = await registerSession();
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  await d.sleep(600);
  return {mcp, session};
}

export default async function run(d) {
  const st = d.prep;
  try { await film(d, st); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally {
    st.mcp?.close();
    st.session?.watch.kill();
  }
}

async function film(d, st) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log.slice(-15), {title: 'Claude · via agnt', pos: 'lane', maxLines: 15}); };
  const call = (s) => ({t: 'call', s});
  const tool = async (name, args, marks) => {
    if (marks) d.mark(marks + '-a');
    const t0 = performance.now();
    const r = await st.mcp.call(name, args, 120000);
    const ms = Math.round(performance.now() - t0);
    if (marks) d.mark(marks + '-b');
    if (r.isError) throw new Error(`${name} returned an error: ${r.text}`);
    console.log(`  ${name} (${ms} ms):\n${r.text.split('\n').map((l) => '    ' + l.slice(0, 160)).join('\n')}`);
    return {...r, ms, s: r.structured};
  };
  const RQ = {proxy_id: d.env.PROXY_ID, audit: 'responsive'};

  // ── Context on motion: the finished page, at desktop width.
  const vo0 = d.say('n0', {wait: false});
  await d.push('#classes', {scale: 1.03, ms: 11000});
  await vo0;

  // ── agnt, in plain words; the release gate's one broad check.
  await d.unfocus({ms: 500, wait: false});
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
  await vo1;
  d.beat('gate');
  const vo1b = d.say('n1b', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await show({t: 'user', s: 'ship the new schedule page'});
  await d.sleep(2600);
  await show(call('release_qa  audit: responsive'));
  await vo1b;
  const rq1 = await tool('release_qa', RQ, 'rq1');
  const f1 = rq1.s.findings || [];
  if (rq1.s.status !== 'FAIL') throw new Error('first gate should fail: ' + rq1.s.header);
  if (!/no recorded findings/.test(rq1.s.verify)) throw new Error('a fresh session should have nothing to verify: ' + rq1.s.verify);
  if (f1.some((f) => f.type === 'a11y')) throw new Error('the app should raise no a11y findings: ' + JSON.stringify(f1));
  const promo = f1.find((f) => f.type === 'overflow' && f.selector === '#promo' && f.severity === 'critical');
  const cover = f1.find((f) => f.type === 'layout' && /Cookie notice/.test(f.selector));
  if (!promo || !cover) throw new Error('expected the banner overflow and the cookie-notice cover: ' + JSON.stringify(f1));
  // The rest are the same overflow seen from its containers (html, body, main).
  const knock = f1.filter((f) => f !== promo && f !== cover);
  if (knock.some((f) => f.type !== 'overflow' || f.severity !== 'info')) throw new Error('unexpected extra findings: ' + JSON.stringify(knock));
  const drilled = (rq1.s.drill_down || []).map((x) => x.target);
  d.beat('found');
  const vo2 = d.say('n2', {wait: false});
  await show({t: 'err', s: `release_qa: FAIL · ${f1.length} findings`},
    {t: 'err', s: `  overflow  #promo  ${promo.severity}`},
    {t: 'err', s: `  layout    ${short(cover.selector)}`},
    {t: 'out', s: `  + ${knock.length} more from the same overflow`},
    {t: 'out', s: `drill-down: ${drilled.length} areas, diagnose layout`});

  // ── The two problems, shown at a phone's width in responsive mode.
  await d.sleep(1300);
  await d.page.evaluate((w) => { window.__devtool_responsive.open(); window.__devtool_responsive.setWidth(w); }, PHONE);
  await hideButton(d); // it would sit on the phone's edge, over the banner and the labels
  await d.sleep(1200);
  await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
  const m0 = await measure(d);
  console.log('  phone, before:', JSON.stringify(m0));
  if (m0.vw !== PHONE) throw new Error(`responsive mode should frame the page at ${PHONE}px, got ${m0.vw}`);
  if (!(m0.promoOver > 0)) throw new Error('the banner should run off a phone screen: ' + JSON.stringify(m0));
  if (!(m0.consentPct >= 27 && m0.consentPct <= 40)) throw new Error(`narration says the notice covers a third of the screen; measured ${m0.consentPct}%`);
  await d.badge('responsive mode', `the page at ${PHONE} px`, {mode: 'stamp', at: 'bottom', holdMs: 1900, sfx: false});
  await label(d, '#promo', `runs ${m0.promoOver} px off the screen`, {tone: 'bad'});
  await d.sleep(3300);
  await label(d, '#consent', `covers ${m0.consentPct}% of the screen`, {tone: 'bad'});
  await vo2;

  // ── Fix both; verify_change rechecks just the recorded findings.
  await d.clearLabels();
  d.beat('fix');
  const vo3 = d.say('n3', {wait: false});
  applyEdits(FIX1);
  await show({t: 'note', s: ''}, call('Edit harborlight/styles.css'),
    {t: 'err', s: '- .promo { min-width: 560px }'},
    {t: 'ok', s: '+ .promo { max-width: 100% }'},
    {t: 'ok', s: '+ .consent: one slim bar, OK on the right'});
  await reload(d);
  const m1 = await measure(d);
  console.log('  phone, after fix 1:', JSON.stringify(m1));
  if (m1.promoOver > 0) throw new Error('fix 1 should keep the banner on screen: ' + JSON.stringify(m1));
  if (!(m1.consentPct < 25)) throw new Error('fix 1 should shrink the notice under a quarter: ' + JSON.stringify(m1));
  if (!(m1.msgOver > 0)) throw new Error('the slim bar\'s one-line message should run off a phone screen: ' + JSON.stringify(m1));
  await d.sleep(500);
  await show({t: 'note', s: ''}, call('verify_change'));
  await vo3;
  const vc = await tool('verify_change', {}, 'vc');
  const counts = /(\d+) resolved, (\d+) persist, (\d+) new/.exec(vc.text);
  if (!counts) throw new Error('verify_change header unreadable: ' + vc.text.split('\n')[0]);
  const [resolved, persist, fresh] = counts.slice(1).map(Number);
  if (!/^verify_change: PASS/.test(vc.text) || resolved !== f1.length || persist || fresh) {
    throw new Error(`verify_change should resolve all ${f1.length} recorded findings: ` + vc.text.split('\n')[0]);
  }
  d.beat('verified');
  const vo3b = d.say('n3b', {wait: false});
  await show({t: 'ok', s: `verify_change: PASS · ${resolved} resolved`},
    {t: 'out', s: `  rechecked only the recorded findings`});
  await label(d, '#promo', 'fits the screen', {tone: 'good'});
  await label(d, '#consent', `${m1.consentPct}% of the screen`, {tone: 'good'});
  await vo3b;

  // ── The gate again: one broad pass finds what the narrow check could not.
  await d.clearLabels();
  await show({t: 'note', s: ''}, call('release_qa  audit: responsive'));
  const rq2 = await tool('release_qa', RQ, 'rq2');
  const f2 = rq2.s.findings || [];
  if (rq2.s.status !== 'FAIL') throw new Error('the second gate should fail on the message line: ' + rq2.s.header);
  if (!/^verify_change: PASS/.test(rq2.s.verify)) throw new Error('nothing recorded should persist: ' + rq2.s.verify);
  const msgSel = [...new Set(f2.map((f) => f.selector))];
  if (!f2.length || msgSel.length !== 1 || !/consent/.test(msgSel[0]) || f2.some((f) => f.type !== 'overflow')) {
    throw new Error('expected only the cookie message overflow: ' + JSON.stringify(f2));
  }
  if (f2.some((f) => f1.some((g) => g.id === f.id))) throw new Error('the regression should be a new finding id');
  d.beat('caught');
  const vo4 = d.say('n4', {wait: false});
  await show({t: 'err', s: `release_qa: FAIL · new: ${msgSel[0]}`},
    {t: 'err', s: `  overflow  ${f2[0].severity}  · ${f2.length} finding${f2.length > 1 ? 's' : ''}`});
  await d.sleep(8000); // the label comes with its words
  await label(d, '.consent-msg', `runs ${m1.msgOver} px off the screen`, {tone: 'bad'});
  await vo4;
  await d.say('n4b');

  // ── One more edit, and a clean gate.
  await d.clearLabels();
  d.beat('wrap');
  const vo5 = d.say('n5', {wait: false});
  applyEdits(FIX2);
  await show({t: 'note', s: ''}, call('Edit harborlight/styles.css'),
    {t: 'err', s: '- .consent-msg { white-space: nowrap }'},
    {t: 'ok', s: '+ .consent-msg { display: block }'});
  await reload(d);
  const m2 = await measure(d);
  console.log('  phone, after fix 2:', JSON.stringify(m2));
  if (m2.msgOver > 0 || m2.promoOver > 0 || !(m2.consentPct < 25)) throw new Error('fix 2 should leave nothing off screen: ' + JSON.stringify(m2));
  await show(call('release_qa  audit: responsive'));
  await vo5;
  const rq3 = await tool('release_qa', RQ, 'rq3');
  if (rq3.s.status !== 'PASS' || (rq3.s.findings || []).length) throw new Error('the last gate should pass clean: ' + rq3.text);
  d.beat('clean');
  const vo5b = d.say('n5b', {wait: false});
  await show({t: 'ok', s: 'release_qa: PASS · 0 findings'},
    {t: 'ok', s: '  phone, tablet, desktop'});
  await label(d, '#consent', 'wraps · fits the screen', {tone: 'good'});
  await d.badge('release_qa · PASS', 'one broad pass · nothing left', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 3000});
  await vo5b;

  // ── Tagline on the finished page.
  await d.clearLabels();
  await d.unhud();
  // Leave responsive mode first, then give the page the full width back.
  await d.page.evaluate(() => window.__devtool_responsive.close());
  await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
  await d.lane(0, {ms: 600});
  await d.sleep(300);
  const vo6 = d.say('n6a', {wait: false, breathMs: 0});
  // Slight: any closer and the cookie bar, which spans the page, is cut.
  await d.push('#classes', {scale: 1.02, ms: 2200});
  await vo6;
  d.mark('tagline');
  await d.sleep(700);
}
