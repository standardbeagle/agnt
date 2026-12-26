// Debug to e2e (v11): one story on the Pulse Ops console (Kestrel Grid).
// "Incidents" opens its drawer in the middle of the dashboard and the map's
// site pins ignore clicks. The user says so in agnt's panel; the scripted AI
// reads the message from the proxy log, diagnoses the live page
// (__devtool.diagnoseLayoutIssues through PROXY EXEC, so agnt's own panel
// shows the receipt, the steps and the agent spotlight), applies the
// showcase's real beat-1 edits to its working copy, reloads, runs the same
// check (the panel turns it into "Verified · issues N → 0"), then writes two
// plain Playwright tests and runs them for real: first against an untouched
// copy of the original app (they must fail, for the bug's reasons), then
// against the fix (they must pass). Every number on screen is read back from
// the page, the proxy log or the test run, and the take throws when a claim
// the narration makes does not hold.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {agent} from './agent.mjs';
import {BEATS} from '../../../showcase/pulse-ops/beats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIVE = path.join(here, '..', 'out', 'live');
const APP = path.join(LIVE, 'app');
const SPEC = path.join(LIVE, 'tests', 'console.e2e.mjs');
const LANE = 600;
const REPORT = 'Incidents opens in the wrong place, and the map pins don\'t click.';

// The check the AI runs before and after the fix. One compact JSON answer, so
// agnt's panel can compare the two runs ("issues" is a problem count).
const DIAG = `(function(){var r=__devtool.diagnoseLayoutIssues();var f=r.findings||[];` +
  `var n=function(k){return f.filter(function(x){return x.check===k}).length};` +
  `var t=f.filter(function(x){return x.check==='containing-block-trap'})[0];` +
  `var p=f.filter(function(x){return x.check==='click-interception'})[0];` +
  `return JSON.stringify({issues:r.count,trap:n('containing-block-trap'),covered:n('click-interception'),zindex:n('ineffective-zindex'),` +
  `trapEl:t?t.selector:'',trapBy:t?String(t.cause||''):'',trapProp:t?String(t.cause_property||''):'',` +
  `coverBy:p?(function(){try{var e=document.querySelector(p.cause);return e&&e.classList.length?'.'+e.classList[0]:String(p.cause)}catch(x){return String(p.cause)}})():''})})()`;

const tail = (sel) => String(sel || '').split(/\s*>\s*/).pop();

// The test file the AI writes: plain Playwright + node:test, no agnt.
const SPEC_SRC = `// console.e2e.mjs: written from what agnt showed on the live page.
// Plain Playwright + node:test: CI runs it without agnt.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const APP = process.env.APP_URL;
let browser, page;
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({viewport: {width: 1536, height: 864}});
});
after(() => browser.close());

test('drawer opens at the window edge', async () => {
  await page.goto(APP);
  await page.click('#open-incidents');
  const vw = page.viewportSize().width;
  const box = await page.locator('#drawer').boundingBox();
  const right = Math.round(box.x + box.width);
  assert.ok(Math.abs(right - vw) <= 2, \`drawer ends at x=\${right} of \${vw}\`);
  assert.ok(box.y < 80, \`drawer starts at y=\${Math.round(box.y)}\`);
});

test('every map pin takes a click', async () => {
  await page.goto(APP);
  const pins = page.locator('.pin');
  await pins.first().waitFor();
  assert.equal(await pins.count(), 9);
  for (let i = 0; i < 9; i++) {
    try {
      await pins.nth(i).click({trial: true, timeout: 1500});
    } catch (e) {
      const hit = String(e.message).match(/<[^\\n<]*?class="([\\w-]+)"[^\\n]*?> intercepts pointer events/);
      assert.fail(hit ? \`.\${hit[1]} intercepts pin \${i + 1}\` : String(e.message).split('\\n')[0]);
    }
  }
});
`;

// Run the spec against one copy of the app; resolves {pass, fail, tests, out}.
const runSpec = (url) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--test', '--test-reporter=tap', SPEC], {env: {...process.env, APP_URL: url}});
  let out = '';
  p.stdout.on('data', (b) => { out += b; });
  p.stderr.on('data', (b) => { out += b; });
  p.on('close', () => {
    const tests = [];
    const re = /^(not )?ok \d+ - (.*)$/gm;
    let m;
    while ((m = re.exec(out))) {
      const after = out.slice(m.index, m.index + 2500);
      const why = (after.match(/drawer ends at x=\d+ of \d+/) || after.match(/\.[\w-]+ intercepts pin \d+/) ||
        after.match(/error: ['|-]*\s*\n?\s*'?([^\n']{8,90})/) || [])[0] || '';
      tests.push({ok: !m[1], name: m[2].trim(), why: why.replace(/^error:\s*['|-]*\s*/, '')});
    }
    resolve({pass: Number((out.match(/^# pass (\d+)/m) || [])[1] || 0), fail: Number((out.match(/^# fail (\d+)/m) || [])[1] || 0), tests, out});
  });
});

// Keep agnt's indicator (and its receipt capsule) clear of a left lane. The
// engine's lane() does this when the indicator has a stored position; this
// covers the case where it has none yet.
const clearIndicator = (d, w) => d.page.evaluate((lw) => {
  const s = window.__devtool_indicator && window.__devtool_indicator.state;
  const bug = s && s.bug;
  if (!bug) return null;
  const r = bug.getBoundingClientRect();
  if (r.left >= lw + 8) return r.left;
  const k = bug.offsetWidth ? r.width / bug.offsetWidth : 1;
  const left = parseFloat(getComputedStyle(bug).left) || 0;
  bug.style.transition = 'left 400ms cubic-bezier(.65,0,.35,1)';
  const x = left + (lw + 24 - r.left) / k;
  bug.style.left = x + 'px';
  if (s.position) s.position = {x, y: s.position.y};
  return x;
}, w);

export async function setup(d) {
  // The upstream made fresh copies on start; a re-run in the same upstream
  // must still start broken.
  const css = fs.readFileSync(path.join(APP, 'styles.css'), 'utf8');
  if (!css.includes('transform: translateZ(0)')) throw new Error('app copy is not the broken stage: restart the upstream');
  fs.rmSync(path.dirname(SPEC), {recursive: true, force: true});
  await d.cf().waitForFunction(() => document.querySelectorAll('.pin').length === 9, undefined, {timeout: 15000});
  await d.sleep(600);
  return {};
}

export default async function run(d) {
  const ag = agent(d);
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 22}); };
  const fresh = async (...lines) => { log.length = 0; await show(...lines); };
  const call = (s) => ({t: 'call', s});
  const out = (s) => ({t: 'out', s});
  const diagnose = async () => { const r = await ag.inner(DIAG); return typeof r === 'string' ? JSON.parse(r) : r; };
  const drawerRight = () => d.cf().evaluate(() => { const b = document.getElementById('drawer').getBoundingClientRect(); return {right: Math.round(b.right), vw: innerWidth, top: Math.round(b.top)}; });
  const pinOnTop = (name) => d.cf().evaluate((n) => {
    const p = [...document.querySelectorAll('.pin')].find((x) => x.textContent === n);
    const b = p.getBoundingClientRect();
    const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return !!top && (top === p || p.contains(top));
  }, name);
  const pin = (name) => d.cf().locator('.pin', {hasText: name});
  // A close-up on agnt's real panel. The stage camera moves the app only, so
  // the panel is magnified in place (transform on the live element, anchored
  // to its corner by the indicator); 1 restores it.
  const panelZoom = (s, ms = 600) => d.page.evaluate(([k, t]) => {
    const root = (window.__devtoolGetMountRoot && window.__devtoolGetMountRoot()) || document;
    const p = root.getElementById ? root.getElementById('__devtool-panel') : document.getElementById('__devtool-panel');
    if (!p) return false;
    const r = p.getBoundingClientRect();
    const fit = Math.min(k, (innerHeight - 40) / r.height, (innerWidth * 0.6) / r.width);
    p.style.transformOrigin = (r.left < innerWidth / 2 ? 'left ' : 'right ') + (r.top > innerHeight / 3 ? 'bottom' : 'top');
    p.style.transition = 'transform ' + t + 'ms cubic-bezier(.3,0,.2,1)';
    p.style.transform = k === 1 ? '' : 'scale(' + fit + ')';
    return fit;
  }, [s, ms]);

  // --- 0s: the bug, on motion ------------------------------------------------
  // Context first (this video is often seen alone), on a slow drift.
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('#open-incidents', {scale: 1.3, ms: 5200});
  await d.moveTo(1450, 260, {ms: 1600});
  await (await push);
  await d.click('#open-incidents', {ms: 350, after: 300});
  const r0 = await drawerRight();
  if (Math.abs(r0.right - r0.vw) <= 2) throw new Error('narration says the drawer opens in the wrong place; it opened at the window edge');
  await vo1;
  const vo1a = d.say('n1a', {wait: false});
  await d.unfocus({ms: 500, wait: false});
  await d.label('#drawer', 'opens mid-page', {tone: 'bad'});
  await d.sleep(2200);
  await d.label('#drawer', 'should be: a panel at the right edge', {tone: 'warn', only: true});
  await vo1a;
  const vo1b = d.say('n1b', {wait: false});
  if (await pinOnTop('Calder Mill')) throw new Error('narration says the pins ignore clicks; Calder Mill is on top');
  await d.clearLabels();
  await d.sleep(1500);
  await d.click(pin('Calder Mill'), {ms: 400, after: 200});
  await d.click(pin('Calder Mill'), {ms: 80, after: 150});
  if (await d.cf().evaluate(() => !!document.querySelector('.pin.selected'))) throw new Error('a pin click landed on the broken page');
  await d.label(pin('Calder Mill'), 'no response · should select', {tone: 'bad'});
  await vo1b;
  await d.clearLabels();
  await d.cf().evaluate(() => document.getElementById('drawer').classList.remove('open'));

  // --- report it from the page ----------------------------------------------
  const vo2 = d.say('n2', {wait: false});
  // Name the product on screen as the voice does, for viewers with no context.
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await d.push('#map', {scale: 1.08, ms: 2400, wait: false});
  await vo2;
  await d.unfocus({ms: 400, wait: false});
  d.beat('panel');
  const vo2b = d.say('n2b', {wait: false});
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(450);
  await panelZoom(1.6);
  await d.sleep(650);
  await d.click('#__devtool-message', {frame: 'chrome', ms: 400});
  // Word by word: per-key typing is slow under the recorder; the words still
  // land one at a time, readable on the magnified panel.
  for (const w of REPORT.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(70); }
  await d.sleep(250);
  await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 350, after: 200});
  await vo2b;
  await d.hold('read the receipt', 500);

  // --- the handoff: the AI reads it ------------------------------------------
  const vo3 = d.say('n3', {wait: false});
  await panelZoom(1, 300);
  await d.sleep(300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();
  const lane = d.lane(LANE, {ms: 700});
  const pl = await ag.proxylog({types: ['panel_message'], limit: 3});
  const report = (pl.entries || []).map((e) => e.panel_message).filter(Boolean).pop();
  if (!report) throw new Error('panel message not in proxylog: ' + JSON.stringify(pl).slice(0, 300));
  await lane;
  await clearIndicator(d, LANE);
  await show(call('read the page message'), {t: 'user', s: report.message.split('\n')[0]});
  await d.sleep(500);

  // --- diagnose the live page -------------------------------------------------
  await show(call('diagnose the layout'));
  const d0 = await diagnose();
  if (!(d0.issues > 0 && d0.trap > 0 && d0.covered > 0)) throw new Error('diagnosis lacks the trap or the covered pins: ' + JSON.stringify(d0));
  await show({t: 'err', s: `${d0.issues} layout issues`},
    out(`${tail(d0.trapEl) || '#drawer'} trapped by ${tail(d0.trapBy)}`),
    out(`  (${d0.trapProp || 'transform'})`),
    out(`${d0.covered} pins covered by ${d0.coverBy}`),
    ...(d0.zindex ? [out(`${d0.zindex} z-index values ignored`)] : []));
  await d.beat('diagnosed');
  await vo3;

  // The two causes, each lit by agnt's own spotlight as the AI inspects it.
  const vo4 = d.say('n4', {wait: false});
  await d.cf().evaluate(() => document.getElementById('drawer').classList.add('open'));
  await d.sleep(200);
  await d.focus('#drawer', {pad: 60, ms: 600, wait: false});
  await ag.inner("__devtool.inspect('#drawer')");
  await show(call('inspect #drawer'), out('position: fixed, held by main'));
  await vo4;
  const vo4b = d.say('n4b', {wait: false});
  await d.cf().evaluate(() => document.getElementById('drawer').classList.remove('open'));
  await d.focus('#map', {pad: 40, ms: 600, wait: false});
  await ag.inner("__devtool.inspect('.map-vignette')");
  await show(call('inspect .map-vignette'), out('a fade layer over every pin'));
  await vo4b;

  // --- the fix: the showcase's real beat-1 edits -------------------------------
  const vo5 = d.say('n5', {wait: false});
  const beat = BEATS.find((b) => b.id === '01-layout');
  for (const [file, from, to] of beat.edits) {
    const f = path.join(APP, file);
    const src = fs.readFileSync(f, 'utf8');
    if (src.split(from).length !== 2) throw new Error(`edit target not found once in ${file}`);
    fs.writeFileSync(f, src.replace(from, to));
  }
  await d.unfocus({ms: 600, wait: false});
  await show({t: 'note', s: ''}, call('edit index.html'), out('move #drawer out of <main>'),
    call('edit styles.css'), {t: 'err', s: '- .main { transform: translateZ(0) }'},
    {t: 'ok', s: '+ .map-vignette { pointer-events: none }'}, {t: 'err', s: '- .trend { z-index: 2 }'});
  await d.sleep(1700);
  await show(call('reload, diagnose again'));
  await ag.inner('setTimeout(function(){location.reload()},30); "reloading"');
  for (let i = 0; ; i++) {
    await d.sleep(200);
    try { if (await d.cf().evaluate(() => !!window.__devtool && window.__devtool_core.isConnected() && document.querySelectorAll('.pin').length === 9 && getComputedStyle(document.querySelector('.main')).transform === 'none')) break; } catch { /* mid-navigation */ }
    if (i > 60) throw new Error('reloaded page never picked up the edits');
  }
  await d.sleep(300);
  const d1 = await diagnose();
  if (d1.issues !== 0) throw new Error(`narration says zero; diagnosed ${d1.issues}: ${JSON.stringify(d1)}`);
  await d.sleep(1800); // the voice gets to the result
  await show({t: 'ok', s: `0 layout issues  (was ${d0.issues})`});
  d.sfx('chime');
  await d.beat('verified');
  await vo5;

  // --- agnt's own record of it: the panel, steps and the verified result ------
  const vo6 = d.say('n6', {wait: false});
  await d.unhud();
  await d.lane(0, {ms: 600});
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(500);
  const verified = await d.page.evaluate(() => {
    const root = (window.__devtoolGetMountRoot && window.__devtoolGetMountRoot()) || document;
    return (root.textContent || '').includes('Verified');
  });
  if (!verified) console.warn('  panel shows no "Verified" result yet');
  await panelZoom(1.6, 700);
  await d.hold('read the steps', 1800);
  await vo6;
  await panelZoom(1, 300);
  await d.sleep(300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));

  // --- proof by hand ---------------------------------------------------------
  const vo7 = d.say('n7', {wait: false});
  await d.click('#open-incidents', {ms: 400, after: 400});
  const r1 = await drawerRight();
  if (Math.abs(r1.right - r1.vw) > 2) throw new Error(`narration says the drawer opens at the edge; it ends at ${r1.right} of ${r1.vw}`);
  await d.sleep(2200);
  await d.click(pin('Calder Mill'), {ms: 450, after: 300});
  if (!(await d.cf().evaluate(() => document.querySelector('.pin.selected')?.textContent))) throw new Error('narration says the pins take clicks; Calder Mill did not select');
  await vo7;
  await d.hideCursor();

  // --- the tests: written, run on the old code (red), then the fix (green) ----
  fs.mkdirSync(path.dirname(SPEC), {recursive: true});
  fs.writeFileSync(SPEC, SPEC_SRC);
  const origURL = `http://127.0.0.1:${Number(d.env.UPSTREAM_PORT) + 100}/`;
  const red = runSpec(origURL);
  const vo8 = d.say('n8', {wait: false});
  await d.lane(LANE, {ms: 600});
  await clearIndicator(d, LANE);
  await fresh(call(`write tests/console.e2e.mjs`),
    out("test('drawer opens at the window edge')"),
    out('  right edge = window width'),
    out("test('every map pin takes a click')"),
    out('  9 × click({trial: true})'));
  await vo8;

  await show({t: 'note', s: ''}, call('node --test  · original code'));
  const r = await red;
  await d.beat('red');
  const vo9 = d.say('n9', {wait: false});
  if (r.pass !== 0 || r.fail !== 2) throw new Error(`narration says both fail on the old code; ${r.pass} pass ${r.fail} fail\n${r.out}`);
  for (const t of r.tests) {
    await show({t: 'err', s: t.name}, out('  ' + (t.why.replace(/^<div class="map-vignette"><\/div>/, '.map-vignette') || 'failed')));
    d.sfx('thud');
    await d.sleep(1500);
  }
  await vo9;

  const green = runSpec(d.env.UPSTREAM_URL);
  const vo10 = d.say('n10', {wait: false});
  await show({t: 'note', s: ''}, call('node --test  · the fix'));
  const g = await green;
  if (g.fail !== 0 || g.pass !== 2) throw new Error(`narration says both pass on the fix; ${g.pass} pass ${g.fail} fail\n${g.out}`);
  for (const t of g.tests) { await show({t: 'ok', s: t.name}); d.sfx('tick'); await d.sleep(350); }
  await show({t: 'ok', s: `${g.pass} pass · ${g.fail} fail`});
  await d.badge('0/2 → 2/2', 'the same tests, before and after the fix', {tone: 'good', mode: 'stamp', at: 'top', holdMs: 2600});
  await vo10;
  // The tagline's first words land on the last shot; the cut to the card is
  // the pause before "browser."
  const vo11 = d.say('n11a', {wait: false, breathMs: 0});
  await d.push('#map', {scale: 1.12, ms: 2400});
  await vo11;
}
