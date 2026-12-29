// Kiln on screen, then the crawl through the AI's own tool call. A full crawl
// with state rendering takes minutes, longer than a take can record, so
// precrawl.mjs runs it just before the takes on the same daemon and project;
// the film shows that crawl's real answer and its real duration (the same as
// splicing out the wait).
import {resetSources} from '../upstream.mjs';
import {designlib, buttonStates, storyKinds} from './designlib.mjs';

const LANE = 780;

export async function setup(d) {
  resetSources();                                 // Kiln's own files; keeps the library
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
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14}); };
  const call = (s) => ({t: 'call', s});

  // ── It looks finished, until the hover. The question sits under the card,
  // clear of its heading and buttons; the Export button loses its text once, on the words.
  const top = await d.box('.card__title >> nth=0'), row = await d.box('.btn--ghost'), last = await d.box('.btn:disabled');
  // The first frame already has room for the question.
  await d.focus({x: top.x, y: top.y, width: 620, height: row.y + row.height - top.y + 64}, {pad: 40, ms: 0});
  const vo1 = d.say('n1', {wait: false});
  const t0 = d.now(), until = (ms) => d.sleep(Math.max(0, t0 + ms - d.now()));
  await d.badge('Did your AI check the hover?', '', {tone: 'info', mode: 'stamp', at: 'bottom', holdMs: 3200, sfx: false});
  const top1 = await d.box('.card__title >> nth=0'), row1 = await d.box('.btn--ghost'), k1 = top1.height / top.height;
  await d.focus({x: top1.x, y: top1.y, width: 560 * k1, height: row1.y + row1.height - top1.y + 36 * k1}, {pad: 40, ms: 5200});
  await until(d.sayDurs.n1 * 1000 - 1900);
  await d.moveTo('.btn--ghost');                    // a real hover, on camera: the text all but vanishes
  d.beat('hover');
  await d.label('.btn--ghost', 'hover', {tone: 'bad', side: 'bottom'});
  await vo1;
  await d.sleep(450);                              // the faded text, held

  // ── A button isn't one look: the pointer leaves and the text comes back.
  await d.clearLabels();
  const vo2 = d.say('n2', {wait: false});
  const n2 = d.now(), at2 = (f) => d.sleep(Math.max(0, n2 + d.sayDurs.n2 * 1000 * f - d.now()));
  await d.moveTo('.card >> nth=1', {ms: 500});
  // Both cards, whole, at the left of the frame: nothing on screen is cut.
  // Measured again: boxes are read through the camera, which has moved.
  const top2 = await d.box('.card__title >> nth=0'), last2 = await d.box('.btn:disabled');
  const k = top2.height / top.height;
  await d.focus({x: top2.x, y: top2.y, width: 760 * k, height: last2.y + last2.height - top2.y + 48 * k}, {pad: 44, ms: 700});   // room for a tag under the last button
  // Each state as the voice names it, for real: a hover, a focus (which shows
  // nothing: the second finding), a disabled button.
  await at2(0.4);
  await d.moveTo('.card >> nth=1 >> .btn >> nth=0', {ms: 400});
  await d.label('.card >> nth=1 >> .btn >> nth=0', 'hover', {tone: 'info', side: 'bottom', outline: false});
  await at2(0.5);
  await d.cf().locator('.btn').first().focus();
  await d.label('.btn >> nth=0', 'keyboard focus', {tone: 'info', side: 'bottom', outline: false});
  await at2(0.6);
  await d.label('.btn:disabled', 'disabled', {tone: 'info', side: 'right', outline: false});
  await vo2;
  await d.hideCursor();

  // ── The crawl.
  await d.clearLabels();
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'user', s: 'check every state of our components'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await vo3;
  const vo3a = d.say('n3a', {wait: false});
  await d.sleep(500);
  await show(call('design_library'), {t: 'more', s: '  {action: "crawl", states: true}'});
  const {st, secs, s0, total} = d.prep;
  // The count stands for the crawl precrawl.mjs ran; its real length follows.
  d.score('{n} of ' + total + ' states rendered', 0, {ms: 1});
  await d.sleep(d.sayDurs.n3a * 1000 * 0.42);
  d.score('{n} of ' + total + ' states rendered', total, {ms: Math.max(1200, d.sayDurs.n3a * 1000 * 0.4)});
  await vo3a;
  const sum = s0.summary;
  if (!(sum.pure > 0) || sum.not_rendered !== 0) throw new Error('unexpected button coverage: ' + JSON.stringify(sum));
  if (storyKinds(s0.findings) !== 'contrast,no_match,no_visible_focus') throw new Error('expected the three story findings, got ' + storyKinds(s0.findings));
  const pages = st.last_crawl?.visited;
  if (pages !== 3 || total !== 137) throw new Error(`the voice says three pages and 137 states; the crawl has ${pages} and ${total}`);
  const vo3b = d.say('n3b', {wait: false});
  await d.sleep(d.sayDurs.n3b * 1000 * 0.3);
  await show({t: 'ok', s: `${pages} pages · ${total} states rendered`});
  await d.sleep(d.sayDurs.n3b * 1000 * 0.3);
  await show({t: 'err', s: `${s0.findings.length} findings`},
    {t: 'note', s: `took ${secs >= 60 ? `${Math.floor(secs / 60)} min ` : ''}${secs % 60} s`});
  await vo3b;
  await d.sleep(300);
  d.mark('app-end');
  await d.sleep(1500);                              // tail past the cut point, so endAt always falls inside the take
}
