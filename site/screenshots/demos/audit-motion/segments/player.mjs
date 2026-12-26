// agnt's animation audit on "Undertow", a synthetic sleep-sounds player that
// looks still while paused. One take against the real agnt stack: the scripted
// AI calls window.__devtool.audit.auditAnimations() through PROXY EXEC, edits
// the working copy, reloads and audits again. The layouts-per-second figure is
// not agnt's: it is Chrome's own LayoutCount (DevTools protocol,
// Performance.getMetrics) over two seconds in which the take changes nothing.
// How many frames
// a second Chrome paints depends on the machine and on the recording.
// The take throws when a number does not support the narration.
import fs from 'node:fs';
import path from 'node:path';
import {FIX} from '../fix.mjs';
import {resetWorkCopy, WORK} from '../upstream.mjs';

const LANE = 600;
const ready = () => document.documentElement.dataset.ready === '1' && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected());
const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return JSON.parse(body.result);
};
const audit = async (d) => {
  const r = await execJSON(d, 'window.__devtool.audit.auditAnimations()');
  return {score: r.score, grade: r.grade, running: r.stats.animationsRunning, issues: r.stats.totalIssues, by: r.findingsByType};
};
const must = (ok, what, got) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(got)?.slice(0, 700)}`); };
const layouts = async (d, ms = 2000) => {
  const get = async () => Object.fromEntries((await d.prep.cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const a = await get();
  await d.sleep(ms);
  const b = await get();
  return Math.round((b.LayoutCount - a.LayoutCount) / (b.Timestamp - a.Timestamp));
};

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.waitFor(ready, undefined, {timeout: 15000});
  const cdp = await d.page.context().newCDPSession(d.page);
  await cdp.send('Performance.enable');
  await d.sleep(500);
  return {cdp};
}
export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const call = (s) => ({t: 'call', s});
  const gap = {t: 'note', s: ''};

  const vo1 = d.say('n1', {wait: false});
  await d.push('#player', {scale: 1.06, ms: 5600});
  const l0 = await layouts(d);
  console.log('  layouts/s, paused, before:', l0);
  must(l0 >= 12, 'narration says the layout is redone over and over', l0);
  await vo1;
  d.beat('busy');
  const vo1b = d.say('n1b', {wait: false});
  await d.score('Layouts a second: {n}', l0, {tone: 'bad'});
  await vo1b;
  await d.sleep(300);

  await d.clearLabels();
  await d.unpill(); // the badge takes its place
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  d.beat('agnt');
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await show({t: 'user', s: 'it is paused. why so busy?'});
  await d.sleep(3300);
  const a0 = await audit(d);
  console.log('  before:', JSON.stringify(a0));
  await show(call('audit the animations'));
  must(a0.grade === 'F' && a0.running === 2, 'narration says F and two animations', a0);
  await vo2b;

  const inf = a0.by['infinite-animation'] || [];
  const lay = a0.by['layout-property-animation'] || [];
  must(inf.length === 2 && ['#glow', '#fill'].every((s) => inf.some((f) => f.selector === s)) && lay.length === 1 && lay[0].selector === '#fill' && /"width"/.test(lay[0].message), 'two endless animations, one of them on width', a0.by);
  d.beat('pumps');
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100 · ${a0.issues} issues`});
  await d.sleep(900);
  await show({t: 'err', s: `${inf.length} infinite animations`});
  await d.sleep(1300);
  await show({t: 'out', s: '  #glow  breathe'});
  await d.label('#cover', 'always fading, a little', {tone: 'bad'});
  await d.sleep(3900);
  await show({t: 'out', s: '  #fill  drift'}, {t: 'err', s: 'animates width: new layout'});
  await d.label('#bar', 'a new layout every frame', {tone: 'bad'});
  await d.score('Layouts a second: {n}', l0, {tone: 'bad'});
  await vo3;

  const over = a0.by['viewport-overlay-amplifier'] || [];
  const blur = a0.by['backdrop-filter-amplifier'] || [];
  must(over.length === 1 && over[0].selector === '#grain' && blur.length === 1 && blur[0].selector === '#panel', 'a full-window grain and a panel blur', a0.by);
  d.beat('cost');
  await d.clearLabels();
  const vo4 = d.say('n4', {wait: false});
  await show({t: 'err', s: 'redrawn on every frame'});
  await d.sleep(3900);
  await show({t: 'out', s: '  #grain  over the whole window'});
  await d.sleep(2300);
  await show({t: 'out', s: '  #panel  blur(14px)'});
  await d.label('#panel', 'blur(14px) behind it', {tone: 'bad'});
  await vo4;

  await d.clearLabels();
  await d.unpill();
  d.beat('fix');
  const vo5 = d.say('n5', {wait: false});
  for (const [f, from, to] of FIX) {
    const p = path.join(WORK, f);
    const s = fs.readFileSync(p, 'utf8');
    must(s.split(from).length === 2, 'edit must match once', from);
    fs.writeFileSync(p, s.replace(from, () => to));
  }
  log.length = 0;
  await show(call('Edit undertow/styles.css'));
  await d.sleep(1300);
  await show({t: 'ok', s: '+ .playing #glow { animation … }'});
  await d.sleep(2200);
  await show({t: 'err', s: '- #fill { animation: drift }'}, {t: 'ok', s: '+ #fill { scaleX(.29) }'});
  await d.sleep(1500);
  await show({t: 'err', s: '- #grain { position: fixed }'});
  await d.sleep(1700);
  await show({t: 'err', s: '- backdrop-filter: blur(14px)'}, {t: 'ok', s: '+ honors reduced motion'});
  await vo5;
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await d.waitFor(ready, undefined, {timeout: 15000});
  await d.sleep(400);
  const a1 = await audit(d);
  console.log('  after:', JSON.stringify(a1));
  must(a1.grade === 'A' && a1.running === 0 && a1.issues === 0, 'narration says A', a1);
  d.beat('after');
  const vo6 = d.say('n6', {wait: false});
  await show(gap, call('audit the animations again'));
  await d.sleep(2700); // the A lands with the voice
  await show({t: 'ok', s: `grade ${a0.grade} ${a0.score} → ${a1.grade} ${a1.score}`}, {t: 'ok', s: `animations running ${a0.running} → ${a1.running}`});
  const l1 = await layouts(d);
  console.log('  layouts/s, paused, after:', l1);
  must(l1 <= 4, 'narration says almost nothing to do', l1);
  await d.score('Layouts a second: {n}', l1, {tone: 'good'});
  await vo6;

  d.beat('play');
  const vo7 = d.say('n7', {wait: false});
  await d.click('#play');
  await d.sleep(700);
  const l2 = await layouts(d, 1600);
  const a2 = await audit(d);
  console.log('  playing:', l2, JSON.stringify({running: a2.running}));
  must(l2 <= 5 && a2.running > 2 && !a2.by['layout-property-animation'], 'narration says the motion is back with almost no layout work', {l2, a2});
  await d.score('Layouts a second: {n}', l2, {tone: 'good'});
  await show({t: 'ok', s: `playing: ${a2.running} animations`});
  await vo7;

  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 600});
  const vo8 = d.say('n8a', {wait: false, breathMs: 0});
  await d.push('#player', {scale: 1.06, ms: 2400});
  await vo8;
  d.mark('tagline');
  await d.sleep(700);
}
