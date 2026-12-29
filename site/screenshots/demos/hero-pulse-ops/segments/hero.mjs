// Pulse Ops, meh to amazing (hero film). One continuous take against the real
// agnt stack: the Kestrel Grid console is served from a per-demo working copy,
// and every beat is the same loop: agnt shows the problem on the live page,
// the scripted AI applies the showcase's real source edit (showcase/pulse-ops/
// beats.mjs) to that copy, reloads through PROXY EXEC, and agnt measures it
// again. The take throws when a measurement does not hold:
//   1. layout diagnostics: findings > 0, then 0, and the drawer opens
//   2. chaos: a swallowed-error incident, then the page reports the failure
//      and agnt's own card turns Verified, with no new swallowed error
//   3. responsive mode at 390: sideways overflow, then Recheck fits
//   4. design audit: a D, then an A after the command-centre theme lands
// Audit numbers are read live (never hard-coded); the narration states only
// directions and targets the take asserts.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BEATS} from '../../../showcase/pulse-ops/beats.mjs';
import {resetWorkCopy} from '../upstream.mjs';
import {applyEdits, cards, clearCards, execJSON, hideButton, incidentsRead, lines, proxylog, reload, swallowDetect, waitFor} from './agnt.mjs';

const demoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORK = path.join(demoDir, 'out', '.work', 'app');
const beat = (id) => BEATS.find((b) => b.id === id);

const LANE = 640;
const TITLE = 'Claude · via agnt';
const call = (s) => ({t: 'call', s});
const appReady = () => {
  const v = document.querySelector('#t-load .tile-val');
  return v && v.textContent.trim() !== '—';
};
// diagnoseLayoutIssues through PROXY EXEC; each finding's element and cause
// are named in the page (#id or tag.class) so the lane reads like code.
const diagnose = (d) => execJSON(d, `(function(){
  function nm(sel){try{var e=sel&&document.querySelector(sel);if(!e)return sel||'';if(e.id)return '#'+e.id;
    var c=(e.getAttribute('class')||'').trim().split(/\\s+/)[0];return e.localName+(c?'.'+c:'')}catch(x){return sel||''}}
  var r=__devtool.diagnoseLayoutIssues();
  return {count:r.count,findings:r.findings.map(function(f){return {check:f.check,el:nm(f.selector),cause:nm(f.cause),prop:f.cause_property}})}})()`);
const designAudit = (d) => execJSON(d, `__devtool.audit.auditDesign().then(function(r){var f=r.findingsByType||{};return {score:r.score,grade:r.grade,n:(r.stats.errors||0)+(r.stats.warnings||0),types:Object.keys(f),detail:Object.keys(f).map(function(k){var v=f[k];var a=Array.isArray(v)?v:(v&&v.findings)||[];return k+':'+(a.length||v.count||'?')+(a[0]?' e.g. '+String(a[0].message||a[0].selector||'').slice(0,90):'')})}})`);
const resp = (d) => d.page.evaluate(() => window.__devtool.responsive.getState());
const short = (sel) => (sel || '').replace(/^html > body > /, '').replace(/^.* > /, '').slice(0, 22);

// Group layout findings by check, worst first: "containing-block-trap ×1".
const ORDER = ['containing-block-trap', 'click-interception', 'content-spill', 'ineffective-zindex', 'clipped-descendant'];
const groups = (fs0) => {
  const g = new Map();
  for (const f of fs0) {
    if (!g.has(f.check)) g.set(f.check, {n: 0, f});
    g.get(f.check).n++;
  }
  return [...g.entries()].map(([check, {n, f}]) => ({check, n, el: f.el, cause: f.cause, prop: f.prop}))
    .sort((a, b) => ORDER.indexOf(a.check) - ORDER.indexOf(b.check));
};

// The fix agnt's content-spill finding names (minmax(0, 1fr) tracks, fluid
// charts), applied with the showcase's own layout beat.
const SPILL_FIX = [
  ['styles.css', 'grid-template-columns: repeat(4, minmax(190px, 1fr));', 'grid-template-columns: repeat(4, minmax(0, 1fr));'],
  ['styles.css', '.chart { width: 560px;', '.chart { width: 100%;'],
];

export async function setup(d) {
  resetWorkCopy();
  await reload(d, appReady);
  await swallowDetect(d);
  await designAudit(d);                       // warms the lazy-loaded detector
  await d.sleep(1500);
  // Start from an empty inbox and no cards (page-load noise is not the story).
  if (d.session) await incidentsRead(d.session.code).catch(() => {});
  await clearCards(d);
  await d.sleep(300);
  const before = await d.snapshot();
  return {before};
}

export default async function run(d) {
  const cf = d.cf();
  const sess = d.session;
  if (!sess) throw new Error('hero-pulse-ops needs "agentSession": true');
  const chaos = (verb, data) => sess.conn.req(`CHAOS ${verb} ${d.env.PROXY_ID}`, data);
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: TITLE, pos: 'lane', maxLines: 20}); };
  const fresh = async (...ls) => { log.length = 0; await show(...ls); };

  try {
    // ── HOOK: context first (this video is often seen alone), on a drift
    // across the dashboard, then the push toward Incidents and the click ──
    const vo0 = d.say('n0', {wait: false});
    await d.push('.top-right', {scale: 1.24, ms: 7200}); // slow drift: never a still frame
    await vo0;
    const vo1 = d.say('n1', {wait: false});
    await d.push('.top-right', {scale: 1.55, ms: 2200}); // keeps moving through "it looks finished"
    await d.click('#open-incidents', {ms: 380, after: 250});
    await vo1;

    // ── What the viewer is looking at, and what should have happened ──
    const vo1b = d.say('n1b', {wait: false});
    await d.unfocus({ms: 650});
    await d.label('#drawer', 'should be: a panel at the right edge', {tone: 'warn'});
    await d.sleep(2600);
    await d.label('#drawer', 'opens mid-page, under the charts', {tone: 'bad', only: true});
    await vo1b;
    await d.clearLabels();

    // ── BEAT 1: layout diagnostics ──
    const vo2 = d.say('n2', {wait: false});
    // Name the product on screen as the voice does, for viewers with no context.
    await d.sleep(3600);
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
    await d.push('.charts', {scale: 1.1, ms: 5200}); // the page keeps moving under the badge
    await vo2;
    await d.unfocus({ms: 500, wait: false});
    const vo2b = d.say('n2b', {wait: false});
    await d.lane(LANE, {ms: 750});
    await fresh({t: 'user', s: 'the Incidents drawer is broken'},
      call('diagnose the layout'));
    const L0 = await diagnose(d);
    if (!(L0.count > 0)) throw new Error('layout diagnostics found nothing on the meh page');
    const G0 = groups(L0.findings);
    await d.sleep(500);
    await show({t: 'err', s: `${L0.count} layout findings`});
    for (const g of G0.slice(0, 4)) {
      await show({t: 'out', s: `${g.check} ×${g.n}`}, {t: 'note', s: `  ${g.el}${g.cause ? ' ← ' + g.cause : ''}${g.prop ? ' · ' + g.prop : ''}`});
      await d.sleep(260);
    }
    await d.score('Layout issues  {n}', L0.count, {tone: 'bad'});
    await vo2b;

    const vo3 = d.say('n3', {wait: false});
    const trap = G0.find((g) => g.check === 'containing-block-trap');
    const eaten = G0.find((g) => g.check === 'click-interception');
    if (!trap || !eaten) throw new Error('narration names the drawer trap and the eaten clicks; findings: ' + G0.map((g) => g.check).join(','));
    await d.frame(['#drawer', '#map'], {pad: 28, ms: 700});
    await d.label('#drawer', 'trapped by main { transform }', {tone: 'bad'});
    await vo3;
    const vo3b = d.say('n3b', {wait: false});
    await d.label('#map', `${eaten.n} clicks eaten by ${eaten.cause}`, {tone: 'bad', only: true});
    await vo3b;
    const vo3c = d.say('n3c', {wait: false});
    // The film's zoom makes the content column ~620px: the tiles and charts
    // are wider and spill under the event feed. agnt's content-spill check
    // names it; the narration says so only when it does.
    const spill = G0.find((g) => g.check === 'content-spill');
    if (!spill) throw new Error('narration names the tiles spilling under the event feed; findings: ' + G0.map((g) => g.check).join(','));
    await d.clearLabels();
    await d.frame(['.tiles', '.feed'], {pad: 24, ms: 700});
    await d.label('.tiles', 'too wide for its column · spills under the feed', {tone: 'bad'});
    await vo3c;

    const vo4 = d.say('n4', {wait: false});
    await d.clearLabels();
    await d.unfocus({ms: 600, wait: false});
    applyEdits(WORK, [...beat('01-layout').edits, ...SPILL_FIX]);
    await show({t: 'note', s: ''}, call('Edit index.html'), {t: 'ok', s: '+ #drawer moved out of <main> to <body>'},
      call('Edit styles.css'), {t: 'err', s: '- .main { transform: translateZ(0) }'},
      {t: 'ok', s: '+ .map-vignette { pointer-events: none }'}, {t: 'err', s: '- .trend { z-index: 2 }'},
      {t: 'ok', s: '+ .tiles { repeat(4, minmax(0, 1fr)) }'}, {t: 'ok', s: '+ .chart { width: 100% }'});
    await reload(d, appReady);
    const L1 = await diagnose(d);
    if (L1.count !== 0) throw new Error(`narration says zero issues; diagnoseLayoutIssues found ${L1.count}: ` + JSON.stringify(L1.findings.slice(0, 3)));
    await show(call('check the layout again'), {t: 'ok', s: `${L0.count} → 0 findings`});
    await d.score('Layout issues  {n}', 0, {tone: 'good'});
    await d.click('#open-incidents', {ms: 450, after: 600});
    const open = await cf.evaluate(() => { const r = document.querySelector('#drawer').getBoundingClientRect(); return r.top >= 0 && r.right <= innerWidth + 1 && r.width > 100; });
    if (!open) throw new Error('drawer did not open inside the viewport after the fix');
    await d.label('.drawer-head', 'opens · on screen', {tone: 'good'});
    await vo4;
    await d.clearLabels();
    await d.click('#close-drawer', {ms: 380, after: 200});

    // ── BEAT 2: chaos, swallowed error, verified ──
    const vo5 = d.say('n5', {wait: false});
    await d.push('.charts', {scale: 1.12, ms: 6000}); // the healthy page, still live
    await vo5;
    const vo5b = d.say('n5b', {wait: false});
    await d.sleep(2200);
    await fresh(call('break the telemetry on purpose'), {t: 'out', s: 'every call fails: 500'},
      {t: 'out', s: 'on /api/telemetry'});
    await chaos('ADD-RULE', {chaos_rule: {id: 'fail-telemetry', type: 'http_error', enabled: true, url_pattern: '/api/telemetry',
      error_codes: [500], error_message: 'chaos: injected failure', probability: 1.0}});
    await chaos('ENABLE');
    await show({t: 'ok', s: 'chaos on · 500 on /api/telemetry'});
    await d.frame(['#live', '.charts'], {pad: 30, ms: 800});
    await d.sleep(800);
    await d.label('#live', 'still says LIVE', {tone: 'bad'});
    await vo5b;

    const vo6 = d.say('n6', {wait: false});
    const swal = await waitFor(async () => (await cards(d)).find((c) => /swallow/i.test(c.kind + ' ' + c.title)), 9000);
    if (!swal) throw new Error('no swallowed-error card: ' + JSON.stringify(await cards(d)));
    let got = [];
    await waitFor(async () => {
      got = got.concat((await incidentsRead(sess.code)).filter((x) => x.source === 'chaos_swallowed_error'));
      return got.length;
    }, 6000, 500);
    if (!got.length) throw new Error('no chaos_swallowed_error in the inbox');
    await vo6;
    const vo6b = d.say('n6b', {wait: false});
    await d.clearLabels();
    await show(call('read agnt’s alerts'), {t: 'err', s: 'the page hid the error'},
      {t: 'note', s: '  ' + got[0].summary.split('\n')[0].replace(/^chaos injected /, 'injected ').replace(/ — possible.*$/, '')});
    await d.score('Swallowed errors  {n}', got.length, {tone: 'bad'});
    await vo6b;

    const vo7 = d.say('n7', {wait: false});
    applyEdits(WORK, beat('02-resilience').edits);
    await show({t: 'note', s: ''}, call('Edit app.js'), {t: 'ok', s: '+ if (!r.ok) throw new Error(`HTTP ${r.status}`)'},
      {t: 'err', s: '- // transient — the next poll will catch up'},
      {t: 'ok', s: '+ console.error(…); setLink("stale")'}, {t: 'ok', s: '+ retry with backoff 1 · 2 · 4 · 8 s'});
    await reload(d);
    const showButton = await hideButton(d); // the framing moves it onto a chart title
    const tR = Date.now();
    await cf.waitForFunction(() => /RECONNECTING/.test(document.querySelector('#live').textContent), undefined, {timeout: 8000});
    await d.frame(['#live', '.charts'], {pad: 30, ms: 500}); // the badge has grown past the last framing
    await d.label('#live', 'RECONNECTING · tells the truth', {tone: 'good'});
    await show({t: 'note', s: 'same chaos · watching the page'});
    // Failures from before the reload can still close a 2s swallow window:
    // drain those, then judge only what the fixed page does.
    await waitFor(() => Date.now() - tR > 2600, 4000);
    await incidentsRead(sess.code).catch(() => {});
    const verified = await waitFor(async () => (await cards(d)).find((c) => c.fp === swal.fp && (c.reported || c.fixed)), 25000);
    console.log('  swallowed card reported after', Date.now() - tR, 'ms');
    if (!verified) throw new Error('the swallowed-error card never turned Verified: ' + JSON.stringify(await cards(d)));
    await vo7;
    d.beat('reported');
    const vo7b = d.say('n7b', {wait: false});
    const again = (await incidentsRead(sess.code)).filter((x) => x.source === 'chaos_swallowed_error').length;
    if (again) throw new Error(`narration says the page stopped swallowing; ${again} new swallowed error(s)`);
    await show(call('read agnt’s alerts'), {t: 'ok', s: 'no new swallowed errors'});
    await d.score('Swallowed errors  {n}', 0, {tone: 'good'});
    await vo7b;
    await chaos('CLEAR');
    await d.clearLabels();
    await d.unfocus({ms: 500});
    await showButton();

    // ── BEAT 3: responsive mode at phone width ──
    await clearCards(d);            // the chaos receipts have had their moment
    await d.unhud();
    await d.unpill();
    await d.lane(0, {ms: 600});
    const vo8 = d.say('n8', {wait: false});
    await d.page.evaluate(() => { window.__devtool.responsive.open(); window.__devtool.responsive.setWidth(390); });
    let st = await waitFor(async () => { const s = await resp(d); return s.analysisWidth === 390 && s.overflow > 0 && s.causes.length ? s : null; }, 8000, 200);
    if (!st) throw new Error('responsive mode at 390 found no sideways overflow on the meh page: ' + JSON.stringify(await resp(d)).slice(0, 300));
    await d.badge(`${st.pageWidth}px page`, `on a ${st.viewportWidth}px phone · +${st.overflow}px sideways`, {tone: 'bad', mode: 'stamp', at: 'bottom', holdMs: 2600});
    await vo8;

    const vo9 = d.say('n9', {wait: false});
    await d.click('button:has-text("Send to AI")', {frame: 'chrome', ms: 600, after: 300});
    await d.hideCursor();
    await d.lane(LANE, {ms: 700, reflow: false, side: 'right'});
    await fresh(call('read your request'));
    const req = await waitFor(async () => (await proxylog(d, {types: ['responsive_request'], limit: 1}))[0], 6000, 300);
    if (!req) throw new Error('responsive_request never reached the proxy log');
    const rq = req.responsive_request || {};
    const causes = (rq.causes && rq.causes.length ? rq.causes : st.causes);
    await show({t: 'err', s: `${rq.width || st.width}px · +${st.overflow}px · ${causes.length} root causes`});
    for (const c of causes.slice(0, 4)) {
      await show({t: 'out', s: `  ${short(c.selector)}  ${c.property || c.prop || c.kind || ''}`.trimEnd()});
      await d.sleep(180);
    }
    applyEdits(WORK, beat('03-responsive').edits);
    await show(call('Edit styles.css'), {t: 'ok', s: '+ @media (max-width: 700px) {'},
      {t: 'ok', s: '+   .tiles  { repeat(2, minmax(0, 1fr)) }'}, {t: 'ok', s: '+   .charts { minmax(0, 1fr) } …'});
    await reload(d, appReady);
    await vo9;

    const vo10 = d.say('n10', {wait: false});
    await d.page.evaluate(() => window.__devtool.responsive.recheck());
    const fit = await waitFor(async () => { const s = await resp(d); return s.analysisWidth === 390 && !s.measuring && s.overflow === 0 ? s : null; }, 8000, 200);
    const m = await cf.evaluate(() => ({page: document.documentElement.scrollWidth, view: innerWidth}));
    if (!fit || m.page > m.view) throw new Error(`narration says it fits at 390; measured ${JSON.stringify(m)} ${JSON.stringify(await resp(d)).slice(0, 200)}`);
    await show(call('recheck 390px'), {t: 'ok', s: `${st.pageWidth}px → ${m.page}px · fits`});
    await d.badge('Fits at 390px', `was ${st.pageWidth}px · sideways scroll ${st.overflow} → 0`, {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 2200});
    await vo10;

    // ── BEAT 4: design audit, then the command-centre theme ──
    await clearCards(d);
    await d.unhud();
    await d.lane(0, {ms: 10, reflow: false});
    await d.page.evaluate(() => window.__devtool.responsive.close());
    await d.sleep(500);
    const vo11 = d.say('n11', {wait: false});
    await d.lane(LANE, {ms: 700});
    await fresh(call('audit the design'));
    const A0 = await designAudit(d);
    if (A0.grade !== 'C') throw new Error(`narration says the design audit grades the look a C; got ${A0.grade} ${A0.score}`);
    await show({t: 'err', s: `grade ${A0.grade} · ${A0.score}/100 · ${A0.n} findings`},
      {t: 'note', s: '  ' + A0.types.slice(0, 3).map((t) => t.replace(/-/g, ' ')).join(' · ')});
    await d.score('Design  {n}/100', A0.score, {tone: 'bad', ms: 400});
    await vo11;

    const vo12 = d.say('n12', {wait: false});
    const amazing = path.join(WORK, 'amazing');
    await hideButton(d);
    for (const f of ['styles.css', 'app.js', 'index.html']) fs.copyFileSync(path.join(amazing, f), path.join(WORK, f));
    await show({t: 'note', s: ''}, call(`Write styles.css · ${lines(path.join(WORK, 'styles.css'))} lines`), {t: 'ok', s: '+ dark tokens, glow, type scale'},
      call(`Write app.js · ${lines(path.join(WORK, 'app.js'))} lines`), {t: 'ok', s: '+ streaming canvas, power-flow map'},
      call('Edit index.html'), {t: 'ok', s: '+ portalled drawer, state banner'});
    await reload(d, () => !!document.querySelector('.state-banner') && document.querySelector('#t-load .tile-val, #t-load b, #t-load') !== null);
    await d.sleep(900);
    const A1 = await designAudit(d);
    if (!(A1.score >= A0.score + 15) || A1.grade !== 'A') throw new Error(`narration says the grade climbs to an A; audit ${A0.grade} ${A0.score} → ${A1.grade} ${A1.score} · ${A1.n} findings left: ${JSON.stringify(A1.detail || A1.types)}`);
    const L2 = await diagnose(d);
    if (L2.count !== 0) throw new Error(`the amazing page has ${L2.count} layout findings`);
    await show(call('audit the design again'), {t: 'ok', s: `grade ${A0.grade} → ${A1.grade} · ${A0.score} → ${A1.score}/100`},
      {t: 'ok', s: 'layout issues still 0'});
    await d.score('Design  {n}/100', A1.score, {tone: 'good'});
    await vo12;

    // ── REVEAL: full frame, meh → command centre ──
    await clearCards(d);            // late chaos receipts never cover the reveal
    await d.unhud();
    await d.unpill();
    await d.lane(0, {ms: 700});
    await d.sleep(500);
    const vo13 = d.say('n13', {wait: false});
    await d.wipe(d.prep.before, {labels: [`BEFORE · ${L0.count} layout bugs · design grade ${A0.grade}`, `AFTER · 0 · design grade ${A1.grade} · verified`],
      ms: 2200, to: 0.5, assert: true});
    await d.sleep(1500);
    await d.wipe(null, {ms: 1300, from: 0.5, to: 1});
    await d.push('#map', {scale: 1.25, ms: 2600});
    await vo13;
    // The tagline's first word lands on the last shot; the cut to the card is
    // the pause before "Give your AI … eyes."
    const vo14 = d.say('n14a', {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; }); // cut on the voice, not the push
    await d.push('#map', {scale: 1.32, ms: 2400});
    await vo14;
  } catch (e) {
    console.error('  TAKE ERROR:', e && e.stack || e);
    throw e;
  } finally {
    await chaos('CLEAR').catch(() => {});
  }
}
