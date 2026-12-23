// Describing a bug against pointing at it. The last stat tile runs under the
// event feed. The description is typed out and never sent; then the tile is
// picked with agnt's element picker, and the message the AI receives is read
// back from the proxy log. The fix is measured on the page.
import {HOUSE, LANE, SPILL_FIX, appReady, applyEdits, call, diagnose, elementLines, guarded, laneLog, pickElement, prepare, reload, sendMessage,
  tagline, workDir} from '../../intro/kit.mjs';
import {demoDir, reset} from '../upstream.mjs';

const WORK = workDir(demoDir);
const ASK = 'this is cut off';
const overlap = (d) => d.cf().evaluate(() => Math.round(document.querySelector('#t-lat').getBoundingClientRect().right
  - document.querySelector('.feed').getBoundingClientRect().left));

export async function setup(d) {
  reset();
  await prepare(d);
}

export default guarded(async (d) => {
  const o0 = await overlap(d);
  if (o0 < 10) throw new Error('the last tile should run under the feed: ' + o0);
  const v0 = d.say('p0', {wait: false});
  await d.push('.tiles', {scale: 1.14, ms: 3000});
  await v0;

  d.beat('describe');
  const v1 = d.say('p1', {wait: false});
  await d.term('explaining it to your AI', {height: 330});
  for (const [s, ms] of [['> the box on the right is cut off', 1500], ['> no, the top row. fourth one', 1500], ['> under the other thing. the list thing', 1700], ['> never mind', 900]]) {
    await d.termLine(s, {tone: 'prompt', keep: 5});
    await d.sleep(ms);
  }
  await v1;
  await d.unterm();
  await d.unfocus({ms: 500});

  d.beat('point');
  const v2 = d.say('p2', {wait: false});
  await d.badge('agnt', HOUSE, {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
  await d.sleep(3400); // the plate has left before agnt's panel opens there
  await pickElement(d, '#t-lat', '#t-lat');
  const msg = await sendMessage(d, ASK);
  await v2;

  d.beat('message');
  const {show, fresh} = laneLog(d);
  const v3 = d.say('p3', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  const ls = elementLines(msg);
  if (!/#t-lat/.test(ls[0]) || !ls.some((l) => /ancestors/.test(l)) || !ls.some((l) => /\d+×\d+/.test(l))) throw new Error('the voice says selector, size and what it sits inside: ' + ls.join('\n'));
  await show({t: 'user', s: `"${ASK}"`});
  for (const s of ls.slice(0, 9)) { await show({t: 'out', s}); await d.sleep(320); }
  await v3;

  d.beat('fix');
  const v4 = d.say('p4', {wait: false});
  const L0 = await diagnose(d);
  const spills = L0.findings.filter((f) => f.check === 'content-spill');
  if (!spills.length) throw new Error('the voice says agnt names the tiles as too wide: ' + JSON.stringify(L0));
  await fresh(call('diagnose the layout'), {t: 'err', s: `content-spill: ${spills[0].el}`}, {t: 'note', s: '  columns never shrink below 190px'});
  await d.sleep(1500);
  applyEdits(WORK, SPILL_FIX);
  await show(call('Edit styles.css'), {t: 'add', s: '.tiles { repeat(4, minmax(0, 1fr)) }'});
  await reload(d, appReady);
  const L1 = await diagnose(d);
  await d.lane(0, {ms: 500});
  await d.unhud();
  const o1 = await overlap(d);
  if (L1.count !== 0 || o1 > 0) throw new Error('the voice says it fits: ' + JSON.stringify({o1, left: L1.findings.slice(0, 3)}));
  await d.frame('.tiles', {pad: 40, ms: 600});
  await d.label('#t-lat', `fits · was ${o0}px under the feed`, {tone: 'good'});
  d.sfx('chime');
  await v4;
  await d.clearLabels();
  await d.unfocus({ms: 400, wait: false});
  await d.say('p5');
  await tagline(d, 'p6a', '.tiles', 1, 1.14);
});
