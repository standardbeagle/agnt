// agnt's DOM and CSS audits on "Juniper Vets", a synthetic front desk. One take
// against the real agnt stack: a real click on a label that focuses the wrong
// field, then the scripted AI calls window.__devtool.auditDOMComplexity() and
// auditCSS() through PROXY EXEC, replaces the working copy with ./fixed,
// reloads and audits again. Every number on screen is read live; the take
// throws when one does not support the narration, or when the fix changed how
// the two forms look.
import fs from 'node:fs';
import path from 'node:path';
import {FIXED, resetWorkCopy, WORK} from '../upstream.mjs';

const LANE = 600;
const ready = () => document.documentElement.dataset.ready === '1';
const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return JSON.parse(body.result);
};
const dom = async (d) => {
  const r = await execJSON(d, 'window.__devtool.auditDOMComplexity()');
  const t = r.raw.issuesByType;
  return {score: r.score, grade: r.grade, elements: r.raw.metrics.totalElements, depth: r.raw.metrics.maxDepth, ids: r.raw.duplicateIds.map((x) => ({id: x.id, count: x.count})),
    issues: r.stats.totalIssues, list: t['large-list']?.[0]?.itemCount || 0, deep: (t['excessive-depth'] || []).length};
};
const css = async (d) => {
  const r = await execJSON(d, 'window.__devtool.auditCSS()');
  return {score: r.score, grade: r.grade, inline: r.raw.metrics.inlineStyleCount, patterns: r.raw.inlinePatterns.length, colors: r.raw.hardcodedColors.length,
    important: r.raw.metrics.importantCount, z: r.raw.zIndexValues, advice: r.modernCSS.opportunities.map((o) => ({type: o.type, feature: o.feature, message: o.message, advisory: o.advisory, n: o.indexCount}))};
};
const must = (ok, what, got) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(got)}`); };
const focused = (d) => d.cf().evaluate(() => document.activeElement.closest('form')?.id || null);
const labelFor = '#owner label:nth-of-type(3)';

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.waitFor(ready, undefined, {timeout: 15000});
  await d.sleep(500);
  return {before: await d.snapshot({indicator: true}), forms: await d.boxOf('#new'), owner: await d.boxOf('#owner')};
}
export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const call = (s) => ({t: 'call', s});
  const gap = {t: 'note', s: ''};

  // ── It looks finished. One real click says otherwise.
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('#owner', {scale: 1.1, ms: 6800});
  await push;
  await d.frame(['#new', '#owner'], {pad: 30, ms: 900});
  await vo1;
  await d.click(labelFor);
  must(await focused(d) === 'new', 'narration says the cursor lands in the other form', await focused(d));
  d.beat('wrong');
  const vo1b = d.say('n1b', {wait: false});
  await d.label(labelFor, 'clicked here', {tone: 'warn'});
  await d.label('#new input:nth-of-type(3)', 'the cursor landed here', {tone: 'bad'});
  await vo1b;
  await d.sleep(350);

  // ── The structure audit.
  const d0 = await dom(d);
  const c0 = await css(d);
  console.log('  before:', JSON.stringify({d0, c0}));
  await d.clearLabels();
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;
  d.beat('dom');
  const vo2b = d.say('n2b', {wait: false});
  await show({t: 'user', s: 'clicking Phone goes wrong'});
  await d.sleep(3800);
  await show(call('audit the page structure'));
  must(d0.grade === 'F', 'narration says F', d0);
  await vo2b;

  const phone = d0.ids.find((x) => x.id === 'phone');
  must(phone && phone.count === 2, 'narration says both forms share the phone ID', d0.ids);
  d.beat('ids');
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'err', s: `grade ${d0.grade} · ${d0.score}/100 · ${d0.issues} issues`});
  await d.sleep(2300);
  await show(...d0.ids.map((x) => ({t: 'err', s: `duplicate ID "${x.id}"  ×${x.count}`})));
  await d.label('#new input:nth-of-type(3)', 'id="phone"', {tone: 'bad'});
  await d.label('#owner input:nth-of-type(3)', 'id="phone" again', {tone: 'bad'});
  await vo3;

  must(d0.list === 320, 'narration says three hundred twenty patients', d0);
  d.beat('list');
  await d.clearLabels();
  const vo4 = d.say('n4', {wait: false});
  await d.sleep(2300);
  await show({t: 'err', s: `large list: ${d0.list} items`}, {t: 'out', s: `  ${d0.elements} elements in the page`}, {t: 'warn', s: `${d0.deep} elements nested too deep (${d0.depth})`});
  await d.label('#list', `${d0.list} rows in the page`, {tone: 'bad'});
  d.cf().evaluate(() => document.getElementById('patients').scrollTo({top: 3200, behavior: 'smooth'})).catch(() => {});
  await vo4;

  // ── The styling audit.
  must(c0.grade === 'F' && c0.inline > 1000 && c0.inline < 2000 && c0.important === 22 && c0.colors >= 10, 'narration: over a thousand inline styles, 22 important', c0);
  d.beat('css');
  await d.clearLabels();
  await d.unpill();
  const vo5 = d.say('n5', {wait: false});
  log.length = 0;
  await show(call('audit the CSS'));
  await d.sleep(3400);
  await show({t: 'err', s: `grade ${c0.grade} · ${c0.score}/100`});
  await d.sleep(1200);
  await show({t: 'err', s: `${c0.inline} inline styles`}, {t: 'out', s: `  ${c0.patterns} repeated, should be classes`});
  await d.label('#patients', `${c0.inline} inline styles on this page`, {tone: 'bad'});
  await d.sleep(2900);
  await show({t: 'warn', s: `${c0.colors} hardcoded colors`});
  await d.sleep(1700);
  await show({t: 'warn', s: `${c0.important} !important`}, {t: 'warn', s: `z-index ${c0.z.map((x) => x.value).join(', ')}`});
  await vo5;

  // ── The fix in the source, then the same page again.
  await d.clearLabels();
  d.beat('fix');
  const vo6 = d.say('n6', {wait: false});
  for (const f of fs.readdirSync(FIXED)) fs.copyFileSync(path.join(FIXED, f), path.join(WORK, f));
  log.length = 0;
  await show(call('Edit front-desk (3 files)'));
  await d.sleep(1500);
  await show({t: 'err', s: '- id="phone"  ×2'}, {t: 'ok', s: '+ id="new-phone"'}, {t: 'ok', s: '+ id="owner-phone"'});
  await d.sleep(2100);
  await show({t: 'err', s: '- every patient in one list'}, {t: 'ok', s: '+ 7 at a time, Back and Next'});
  await d.sleep(2700);
  await show({t: 'err', s: '- style="color: #33416f; …"'}, {t: 'ok', s: '+ color: var(--muted)'});
  await vo6;
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await d.waitFor(ready, undefined, {timeout: 15000});
  await d.waitFor(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  await d.sleep(300);
  const d1 = await dom(d);
  const c1 = await css(d);
  console.log('  after:', JSON.stringify({d1, c1}));
  must(d1.grade === 'A' && d1.issues === 0 && c1.grade === 'A' && c1.inline === 0 && c1.important === 0, 'narration says both reach A', {d1, c1});
  d.beat('after');
  const vo7 = d.say('n7', {wait: false});
  await show(gap, call('reload · both audits'));
  await d.sleep(4900); // the grades land with the voice
  await show({t: 'ok', s: `structure ${d0.grade} ${d0.score} → ${d1.grade} ${d1.score}`}, {t: 'ok', s: `  ${d0.elements} → ${d1.elements} elements`},
    {t: 'ok', s: `styling ${c0.grade} ${c0.score} → ${c1.grade} ${c1.score}`}, {t: 'ok', s: `  ${c0.inline} → ${c1.inline} inline styles`});
  await d.sleep(1900);
  await d.click(labelFor);
  must(await focused(d) === 'owner', 'narration says the label finds the right field', await focused(d));
  await d.label('#owner input:nth-of-type(3)', 'the right field', {tone: 'good'});
  await vo7;

  // ── Advice, which the score ignores.
  const tip = c1.advice.find((o) => o.type === 'sibling-index');
  must(tip && tip.n === 7 && tip.advisory === true && c1.score === 100, 'narration says seven rules, advice only', c1);
  d.beat('advice');
  await d.clearLabels();
  const vo8 = d.say('n8', {wait: false});
  await d.sleep(1500);
  await show(gap, {t: 'note', s: 'advice, not scored'}, {t: 'out', s: `  ${tip.n} :nth-child() rules`}, {t: 'out', s: `  → ${tip.feature.split(" / ")[0]}`});
  await d.label('.week', `${tip.n} rules, one per day`, {tone: 'info'});
  await vo8;

  // ── Same forms: compare the pixels of both with the first snapshot.
  await d.clearLabels();
  await d.unhud();
  await d.lane(0, {ms: 600});
  await d.cf().evaluate(() => document.activeElement.blur());
  await d.sleep(250);
  const after = await d.snapshot({indicator: true});
  for (const k of ['forms', 'owner']) {
    const df = await d.diff(d.prep.before, after, d.prep[k]);
    console.log('  pixels changed', k, df.fraction);
    must(df.fraction < 0.002, 'narration says the forms look the same', df);
  }
  const vo9 = d.say('n9a', {wait: false, breathMs: 0});
  await d.push('#owner', {scale: 1.05, ms: 2400});
  await vo9;
  d.mark('tagline');
  await d.sleep(700);
}
