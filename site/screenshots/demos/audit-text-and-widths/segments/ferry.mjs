// agnt's text and width checks on "Halden Ferries", a synthetic booking page in
// English and German. One take against the real agnt stack: the scripted AI
// calls checkResponsiveRisk(), checkTextFragility() and the function behind the
// responsive_audit tool (window.__devtool_responsive.audit) through PROXY EXEC,
// edits the working copy's styles.css, and checks both languages again. Sizes
// on screen are read live; the take throws when one does not support the
// narration. Only the risk findings the story uses are listed on screen.
import fs from 'node:fs';
import path from 'node:path';
import {FIX} from '../fix.mjs';
import {resetWorkCopy, WORK} from '../upstream.mjs';

const LANE = 600;
const PHONE = 375;
const inLang = (l) => document.documentElement.dataset.ready === l && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected());
const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return JSON.parse(body.result);
};
const flat = (r) => r.issues.flatMap((i) => i.issues.map((x) => ({selector: i.selector, text: i.text, ...x})));
const risk = async (d) => flat(await execJSON(d, 'window.__devtool.checkResponsiveRisk()'));
const text = async (d) => flat(await execJSON(d, 'window.__devtool.checkTextFragility()'));
const widths = async (d) => {
  const r = await execJSON(d, `window.__devtool_responsive.audit({raw:true}).then(function(x){return typeof x==='string'?JSON.parse(x):x})`);
  return Object.entries(r.viewports).map(([name, v]) => ({name, width: v.width, issues: v.issues}));
};
const must = (ok, what, got) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(got)?.slice(0, 700)}`); };
// Responsive mode stacks its page above the engine's label layer.
const label = async (d, sel, t, opts) => {
  await d.label(sel, t, opts);
  await d.page.evaluate(() => { const l = document.getElementById('__agnt_stage_labels'); if (l) l.style.zIndex = '2147483639'; });
};
const phoneView = async (d, lang) => {
  // Responsive mode reads the page's width on a timer. While recording, the
  // frame can still be moving then, so measure again once it has arrived.
  await d.page.evaluate((w) => { window.__devtool_responsive.open(); window.__devtool_responsive.setWidth(w); }, PHONE);
  await d.waitFor((w) => document.documentElement.clientWidth === w, PHONE, {timeout: 15000});
  await d.waitFor(inLang, lang, {timeout: 15000});
  await d.sleep(400);
  const state = () => d.page.evaluate(() => { const s = window.__devtool_responsive.getState(); return {sees: s.measuredWidth, busy: s.measuring}; });
  let s = await state();
  if (s.busy || s.sees !== PHONE) { await d.page.evaluate(() => window.__devtool_responsive.captureShifts()); s = await state(); }
  must(s.sees === PHONE, 'responsive mode should read phone width from the page', s);
};

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.waitFor(inLang, 'en', {timeout: 15000});
  await d.sleep(500);
  return {};
}
export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const call = (s) => ({t: 'call', s});
  const gap = {t: 'note', s: ''};

  const t0 = await text(d);
  must(t0.length === 0, 'narration says the English page looks finished', t0);
  const vo1 = d.say('n1', {wait: false});
  await d.push('#trip', {scale: 1.07, ms: 9000});
  await vo1;

  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  d.beat('agnt');
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await show({t: 'user', s: 'what could break on this page?'});
  const r0 = await risk(d);
  await vo2b;

  // ── Predicted, at desktop width, with nothing broken yet.
  const min = r0.find((x) => x.type === 'min-width-too-large' && x.selector === '#times');
  const taps = r0.filter((x) => x.type === 'small-touch-target');
  must(min && min.details.minWidth === '720px' && min.details.breakpointsAffected.includes(375), 'narration says the timetable needs 720 pixels', r0);
  must(taps.length === 2 && taps.every((x) => x.details.width === '26px'), 'narration says these buttons are too small', taps);
  d.beat('risk');
  const vo3 = d.say('n3', {wait: false});
  await show(call('look for what will break'));
  await d.sleep(5300);
  await show({t: 'err', s: `#times  min-width ${min.details.minWidth}`}, {t: 'out', s: `  too wide at ${min.details.breakpointsAffected.join(', ')}`});
  await d.label('#times', `can't go under ${min.details.minWidth}`, {tone: 'warn'});
  await d.sleep(5800);
  await show({t: 'warn', s: `${taps.length} touch targets too small`}, {t: 'out', s: `  ${taps[0].details.width} wide, 44px recommended`});
  await d.label('.step', `${taps[0].details.width} buttons`, {tone: 'warn'});
  await vo3;

  // ── Proven, at three widths.
  await d.clearLabels();
  await show(gap, call('audit every width'));
  const a0 = await widths(d);
  const phone0 = a0.find((v) => v.width === PHONE);
  const off = phone0.issues.filter((i) => i.severity === 'critical' && /horizontal scroll/.test(i.message));
  const wide = off.find((i) => i.selector === '#times');
  must(wide && a0.filter((v) => v.width !== PHONE).every((v) => !v.issues.some((i) => i.severity === 'critical')), 'the phone breaks, the other widths do not', a0);
  await phoneView(d, 'en');
  const price = await d.cf().evaluate(() => document.querySelector('#times td:last-child').getBoundingClientRect().left);
  must(price > PHONE, 'narration says the prices are off the screen', price);
  d.beat('phone');
  const vo4 = d.say('n4', {wait: false});
  await d.sleep(4000);
  await show(...a0.filter((v) => v.width !== PHONE).map((v) => ({t: 'ok', s: `${v.name} ${v.width}  fits`})));
  await d.sleep(2600);
  await show({t: 'err', s: `${phone0.name} ${PHONE}  +${wide.details.overflow} px off the side`});
  await label(d, '.table', `the timetable runs ${wide.details.overflow} px off the side`, {tone: 'bad'});
  await vo4;

  // ── German, back at desktop width.
  await d.clearLabels();
  await d.page.evaluate(() => window.__devtool_responsive.close());
  await d.sleep(500);
  await d.waitFor(inLang, 'en', {timeout: 15000});
  d.beat('german');
  const vo5 = d.say('n5', {wait: false});
  await d.click('#de');
  await d.sleep(400);
  await d.waitFor(inLang, 'de', {timeout: 15000});
  const t1 = await text(d);
  const cut = t1.filter((x) => x.type === 'clipped');
  const book = cut.find((x) => x.selector === '#book');
  must(cut.length === 2 && book, 'narration says two are cut off, one the Book button', t1);
  await vo5;
  d.beat('clipped');
  const vo5b = d.say('n5b', {wait: false});
  await show(gap, call('check for cut-off text'), ...cut.flatMap((x) => [{t: 'err', s: x.text}, {t: 'out', s: `  ${x.details.hiddenContent} hidden`}]));
  await d.label('.what', `${cut.find((x) => x !== book).details.hiddenContent} hidden`, {tone: 'bad'});
  await d.sleep(3000);
  await d.label('#book', `${book.details.hiddenContent} hidden`, {tone: 'bad', side: 'bottom'});
  await vo5b;

  // ── The fix.
  await d.clearLabels();
  d.beat('fix');
  const vo6 = d.say('n6', {wait: false});
  const p = path.join(WORK, 'styles.css');
  let s = fs.readFileSync(p, 'utf8');
  for (const [from, to] of FIX) { must(s.split(from).length === 2, 'edit must match once', from); s = s.replace(from, () => to); }
  fs.writeFileSync(p, s);
  log.length = 0;
  await show(call('Edit halden/styles.css'));
  await d.sleep(2500);
  await show({t: 'err', s: '- table { min-width: 720px }'}, {t: 'ok', s: '+ @container: stacked rows'});
  await d.sleep(2900);
  await show({t: 'ok', s: '+ .step button { 44px × 44px }'});
  await d.sleep(2000);
  await show({t: 'err', s: '- #book { width: 150px; nowrap }'}, {t: 'ok', s: '+ #book { width: 100% }'}, {t: 'ok', s: '+ overflow-wrap: anywhere'});
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await d.waitFor(inLang, 'de', {timeout: 15000});
  await vo6;
  const vo6b = d.say('n6b', {wait: false});
  await show(gap, call('audit every width · text'));

  // ── Both languages, all three widths.
  const t2 = await text(d);
  const de = await widths(d);
  must(t2.filter((x) => x.severity === 'error').length === 0 && de.every((v) => v.issues.length === 0), 'narration says nothing is cut off in German', {t2, de});
  await d.agentExec('setTimeout(function(){location.search=""},30); "english"');
  await d.sleep(400);
  await d.waitFor(inLang, 'en', {timeout: 15000});
  const t3 = await text(d);
  const en = await widths(d);
  must(t3.filter((x) => x.severity === 'error').length === 0 && en.every((v) => v.issues.length === 0), 'narration says nothing is cut off in English', {t3, en});
  const r1 = await risk(d);
  must(!r1.some((x) => ['min-width-too-large', 'small-touch-target', 'table-not-scrollable'].includes(x.type)), 'the two weak spots are gone', r1);
  await d.agentExec('setTimeout(function(){location.search="?lang=de"},30); "german"');
  await d.sleep(400);
  await d.waitFor(inLang, 'de', {timeout: 15000});
  await phoneView(d, 'de');
  const left = await d.cf().evaluate(() => { const r = document.querySelector('#times td:last-child').getBoundingClientRect(); return {right: r.right, sw: document.documentElement.scrollWidth}; });
  must(left.right <= PHONE && left.sw <= PHONE, 'the prices are on the phone screen', left);
  await vo6b;
  d.beat('after');
  const vo7 = d.say('n7', {wait: false});
  await label(d, '#times', 'prices back on screen', {tone: 'good'});
  await d.sleep(2600);
  await d.clearLabels();
  await d.cf().evaluate(() => document.getElementById('book').scrollIntoView({block: 'center', behavior: 'smooth'}));
  await d.sleep(800);
  await label(d, '#book', 'the whole label fits', {tone: 'good'});
  await d.sleep(1500);
  await show({t: 'ok', s: `Deutsch  ${de.map((v) => v.width).join(' · ')}  clean`}, {t: 'ok', s: `English  ${en.map((v) => v.width).join(' · ')}  clean`});
  await vo7;

  await d.clearLabels();
  await d.unhud();
  await d.page.evaluate(() => window.__devtool_responsive.close());
  await d.waitFor(inLang, 'de', {timeout: 15000});
  await d.lane(0, {ms: 600});
  await d.sleep(200);
  const vo8 = d.say('n8a', {wait: false, breathMs: 0});
  await d.push('#pay', {scale: 1.06, ms: 2400});
  await vo8;
  d.mark('tagline');
  await d.sleep(700);
}
