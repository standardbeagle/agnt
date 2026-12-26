// agnt's performance audit on "Hollin Bikes", a synthetic shop page behind a
// slow line. One take against the real agnt stack: the scripted AI calls
// window.__devtool.auditPerformance() through PROXY EXEC (what MCP proxy exec
// sends), edits the working copy's index.html, reloads, and audits again. The
// line's speed never changes. Every number on screen is read live from the
// audit; the take throws when a number does not support the narration.
import fs from 'node:fs';
import path from 'node:path';
import {resetWorkCopy, WORK} from '../upstream.mjs';

const LANE = 620;
const loaded = () => document.readyState === 'complete' && !!document.getElementById('chat');

// Real PROXY EXEC of an expression; returns the value, JSON round-tripped.
const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return JSON.parse(body.result);
};
const audit = async (d) => {
  const r = await execJSON(d, 'window.__devtool.auditPerformance()');
  return {score: r.score, grade: r.grade, lcp: r.raw.coreWebVitals.lcp, fcp: r.raw.coreWebVitals.fcp,
    scripts: r.raw.blockingScripts, images: r.raw.unoptimizedImages, third: r.raw.thirdPartyImpact, slow: r.raw.slowestResources};
};
const reload = async (d, during) => {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(350);
  if (during) await during();
  await d.waitFor(loaded, undefined, {timeout: 25000});
  await d.waitFor(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  await d.sleep(350);
};
const secs = (ms) => (ms / 1000).toFixed(1) + ' s';
const must = (ok, what, got) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(got)}`); };
const mb = (s) => (/MB$/.test(s) ? parseFloat(s) : parseFloat(s) / 1024);

const edit = (pairs) => {
  const p = path.join(WORK, 'index.html');
  let s = fs.readFileSync(p, 'utf8');
  for (const [from, to] of pairs) {
    must(s.split(from).length === 2, `edit must match once: ${from}`, s.split(from).length - 1);
    s = s.replace(from, () => to);
  }
  fs.writeFileSync(p, s);
};
const FIX = [
  ['<script src="/shop.js">', '<script defer src="/shop.js">'],
  ['<script src="http://reviews', '<script defer src="http://reviews'],
  ['<script src="http://chat', '<script defer src="http://chat'],
  ['src="/hero.png"', 'src="/hero-960.webp"'],
  ...['trail', 'city', 'cargo'].map((n) => [`src="/${n}.png"`, `loading="lazy" src="/${n}-400.webp"`]),
];

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.waitFor(loaded, undefined, {timeout: 25000});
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

  // ── The finished page on motion, then the same page loading.
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('#hero', {scale: 1.07, ms: 6400});
  await push;
  await vo1;
  const vo1b = d.say('n1b', {wait: false});
  await d.unfocus({ms: 300});
  await d.sleep(900); // the blank page comes as the voice names it
  await reload(d, async () => {
    await d.waitFor(() => !!document.getElementById('hero'), undefined, {timeout: 12000});
    await d.sleep(500);
    d.beat('crawl');
  });
  const a0 = await audit(d);
  console.log('  before:', JSON.stringify(a0));
  must(a0.lcp.value > 4000 && a0.lcp.value < 6500 && a0.lcp.rating === 'poor', 'narration says over four seconds, poor', a0.lcp);
  must(a0.fcp.value > 1200, 'narration says a blank screen first', a0.fcp);
  must(a0.grade === 'F', 'narration says F', a0.grade);
  await d.label('#hero', `blank for ${secs(a0.fcp.value)} · photo after ${secs(a0.lcp.value)}`, {tone: 'bad'});
  await vo1b;

  // ── agnt, and the audit through the AI's own call.
  await d.clearLabels();
  await d.lane(LANE, {fit: 'scale'});
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;
  d.beat('audit');
  const vo2b = d.say('n2b', {wait: false});
  await show({t: 'user', s: 'customers say the shop is slow'});
  await d.sleep(2900);
  await show(call('audit the speed'));
  await vo2b;

  d.beat('lcp');
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100`});
  await d.sleep(1500);
  await show({t: 'err', s: `LCP ${secs(a0.lcp.value)} · ${a0.lcp.rating}`}, {t: 'out', s: `  main picture; good is ${secs(a0.lcp.target)}`});
  await d.score('Main picture after  {n} ms', a0.lcp.value, {tone: 'bad'});
  await d.label('#hero', `LCP ${secs(a0.lcp.value)}`, {tone: 'bad'});
  await vo3;

  // ── Why: the scripts.
  must(a0.scripts.length === 3 && a0.scripts.filter((s) => s.isExternal).length === 2, 'narration says three scripts, two from other companies', a0.scripts);
  d.beat('scripts');
  await d.clearLabels();
  const vo4 = d.say('n4', {wait: false});
  await d.sleep(1300);
  await show(gap, {t: 'err', s: `${a0.scripts.length} render-blocking scripts`});
  const timeOf = (dom) => a0.third.find((t) => t.domain === dom);
  for (const s of a0.scripts) {
    await d.sleep(1900);
    const t = timeOf(s.domain);
    await show({t: 'out', s: `  ${s.isExternal ? s.domain + "/" : ""}${s.src.split('/').pop()}${t ? ` ${t.totalTime} ms` : ''}`});
    if (s.domain === 'chat.localhost') await d.label('#chat', 'one blocking script, for this button', {tone: 'warn'});
  }
  await vo4;

  // ── Why: the photos.
  const hero = a0.images.find((i) => i.selector === '#hero');
  must(a0.images.length === 4 && hero && mb(hero.size) > 5.4 && mb(hero.size) < 6, 'narration says almost six megabytes', a0.images);
  const heroW = await d.cf().evaluate(() => document.getElementById('hero').offsetWidth);
  const ratio = Number(hero.dimensions.split('x')[0]) / heroW;
  must(ratio > 3.8 && ratio < 4.4, 'narration says four times wider than its space', ratio);
  d.beat('photos');
  await d.clearLabels();
  const vo5 = d.say('n5', {wait: false});
  await d.sleep(900);
  await show(gap, {t: 'err', s: `${a0.images.length} unoptimized images`}, ...a0.images.map((i) => ({t: 'out', s: `  ${i.selector}  ${i.size}  ${i.dimensions}`})));
  await d.sleep(1300);
  await d.label('#hero', `${hero.size} · ${hero.dimensions} in a ${heroW} px space`, {tone: 'bad'});
  await vo5;

  // ── The fix in the source, then the same reload.
  await d.clearLabels();
  await d.unpill();
  d.beat('fix');
  const vo6 = d.say('n6', {wait: false});
  edit(FIX);
  log.length = 0;
  await show(call('Edit hollin/index.html'));
  await d.sleep(2600);
  await show({t: 'ok', s: '+ <script defer src=…>  ×3'});
  await d.sleep(2600);
  await show({t: 'err', s: '- hero.png'}, {t: 'ok', s: '+ hero-960.webp'},
    {t: 'err', s: '- trail.png · city.png · cargo.png'}, {t: 'ok', s: '+ 400 px .webp, loading="lazy"  ×3'});
  await vo6;
  await show(gap, call('audit the speed again'));
  await reload(d);
  const a1 = await audit(d);
  console.log('  after:', JSON.stringify(a1));
  must(a1.lcp.value < 1000 && a1.lcp.rating === 'good', 'narration says under a second', a1.lcp);
  must(a1.grade === 'A' && !a1.scripts.length && !a1.images.length, 'narration says A', a1);
  d.beat('after');
  const vo7 = d.say('n7', {wait: false});
  await d.sleep(2700);
  await show({t: 'ok', s: `LCP ${secs(a0.lcp.value)} → ${secs(a1.lcp.value)}`},
    {t: 'ok', s: `blocking scripts ${a0.scripts.length} → ${a1.scripts.length}`}, {t: 'ok', s: `oversized images ${a0.images.length} → ${a1.images.length}`});
  await d.score('Main picture after  {n} ms', a1.lcp.value, {tone: 'good'});
  await d.label('#hero', `LCP ${secs(a1.lcp.value)} · was ${secs(a0.lcp.value)}`, {tone: 'good'});
  await d.sleep(1300);
  await show({t: 'ok', s: `grade ${a0.grade} ${a0.score} → ${a1.grade} ${a1.score}`});
  await vo7;

  // ── What did not get faster.
  const chat = a1.third.find((t) => t.domain === 'chat.localhost');
  must(chat && chat.totalTime > 1200 && a1.lcp.value < chat.totalTime, 'narration says the chat script is still slow but no longer blocks', a1.third);
  d.beat('widget');
  const vo8 = d.say('n8', {wait: false});
  await show(gap, {t: 'warn', s: `chat.localhost still ${chat.totalTime} ms`});
  await d.label('#chat', `still ${secs(chat.totalTime)}, after the page`, {tone: 'warn', only: true});
  await vo8;

  await d.clearLabels();
  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 600});
  const vo9 = d.say('n9a', {wait: false, breathMs: 0});
  await d.push('#hero', {scale: 1.06, ms: 2400});
  await vo9;
  d.mark('tagline');
  await d.sleep(700);
}
