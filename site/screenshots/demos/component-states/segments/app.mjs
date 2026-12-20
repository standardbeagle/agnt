// Kiln on screen, then the crawl through the AI's own tool call. A full crawl
// with state rendering takes minutes, longer than a take can record, so
// precrawl.mjs runs it just before the takes on the same daemon and project;
// the film shows that crawl's real answer and its real duration (the same as
// splicing out the wait).
import {resetWorkCopy} from '../upstream.mjs';
import {designlib, buttonStates, storyKinds} from './designlib.mjs';

const LANE = 600;

export async function setup(d) {
  resetWorkCopy();                                // Kiln's own files; keeps the library
  const st = await designlib(d, 'STATUS');
  const lc = st.last_crawl || {};
  const secs = Math.round((Date.parse(lc.ended_at) - Date.parse(lc.started_at)) / 1000);
  if (!(secs > 0)) throw new Error('no finished crawl: run precrawl.mjs first (' + JSON.stringify(st).slice(0, 200) + ')');
  const s0 = await buttonStates(d);
  const all = await designlib(d, 'STATES', {});     // every component: the library-wide count
  if (!(all.summary?.planned > s0.summary.planned)) throw new Error('library-wide states: ' + JSON.stringify(all.summary));
  return {st, secs, s0, total: all.summary.planned};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 14}); };
  const call = (s) => ({t: 'call', s});

  // ── It looks finished — until the hover: open on the Export button losing its text.
  const vo1 = d.say('n1', {wait: false});
  // Close on the first card's buttons; the hover lands as the voice says it.
  const top = await d.box('.card__title >> nth=0'), row = await d.box('.btn--ghost'), last = await d.box('.btn:disabled');
  const t0 = Date.now(), until = (ms) => d.sleep(Math.max(0, t0 + ms - Date.now()));
  await d.focus({x: top.x, y: top.y, width: 620, height: row.y + row.height - top.y}, {pad: 40, ms: 900});
  await until(d.sayDurs.n1 * 1000 - 1900);
  await d.moveTo('.btn--ghost');                    // a real hover, on camera: the text all but vanishes
  d.beat('hover');
  await d.label('.btn--ghost', 'hover', {tone: 'bad'});
  await vo1;
  await d.sleep(700);                              // the faded text, held

  // ── A button isn't one look.
  await d.clearLabels();
  const vo2 = d.say('n2', {wait: false});
  await d.moveTo('.card >> nth=1', {ms: 500});     // off the button; then out of the picture
  await d.hideCursor();
  // Both cards, whole, at the left of the frame: nothing on screen is cut.
  // Measured again: boxes are read through the camera, which has moved.
  const top2 = await d.box('.card__title >> nth=0'), last2 = await d.box('.btn:disabled');
  const k = top2.height / top.height;
  await d.focus({x: top2.x, y: top2.y, width: 760 * k, height: last2.y + last2.height - top2.y}, {pad: 44, ms: 700});
  await d.label('.btn:disabled', 'disabled', {tone: 'info'});
  await vo2;

  // ── The crawl.
  await d.clearLabels();
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'user', s: 'check every state of our components'}, call('design_library {action:"crawl", states:true}'));
  await vo3;
  const {st, secs, s0, total} = d.prep;
  const sum = s0.summary;
  if (!(sum.pure > 0) || sum.not_rendered !== 0) throw new Error('unexpected button coverage: ' + JSON.stringify(sum));
  if (storyKinds(s0.findings) !== 'contrast,no_match,no_visible_focus') throw new Error('expected the three story findings, got ' + storyKinds(s0.findings));
  const pages = st.last_crawl?.visited;
  await show({t: 'ok', s: `${pages} pages · ${total} states rendered`}, {t: 'note', s: `in ${Math.floor(secs / 60)} min ${secs % 60} s`},
    {t: 'err', s: `${s0.findings.length} findings`});
  await d.sleep(1300);
  d.mark('app-end');
  await d.sleep(1500);                              // tail past the cut point, so endAt always falls inside the take
}
