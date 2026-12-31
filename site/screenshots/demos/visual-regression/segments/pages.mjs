// Visual regression on "Nightjar Observatory", four pages that share one
// stylesheet. One take against the real agnt stack: the scripted AI takes a
// baseline with the `snapshot` tool, makes the times on the home page bigger,
// and compares. The ticket page has changed too. It narrows the change and
// compares again. Every size on screen is read from agnt's report, and the
// pictures shown are the files agnt saved. The take throws unless the first
// comparison names exactly the home page and the ticket, the seat number is
// really cut off, and the last comparison leaves only the home page different.
import fs from 'node:fs';
import path from 'node:path';
import {CHANGE, NARROW} from '../fix.mjs';
import {APP, resetWorkCopy} from '../upstream.mjs';
import {connect, dataURL, must, PAGES} from './snapshots.mjs';

const LANE = 600;
const NAME = 'before-bigger-times';

const edit = (pairs) => {
  const p = path.join(APP, 'nightjar.css');
  let s = fs.readFileSync(p, 'utf8');
  for (const [from, to] of pairs) { must(s.split(from).length === 2, 'edit must match once', from); s = s.replace(from, () => to); }
  fs.writeFileSync(p, s);
};
// How much of the seat number a visitor can see on the ticket, 0 to 1.
const seatShown = (d) => d.cf().evaluate(() => {
  const s = document.querySelector('#seat b').getBoundingClientRect(), t = document.querySelector('.ticket__main').getBoundingClientRect();
  return Math.max(0, Math.min(s.right, t.right) - s.left) / s.width;
});
// Lay one of agnt's saved pictures exactly over the page it was taken of.
const picture = (d, file) => d.cf().evaluate(async (src) => {
  const i = new Image();
  i.className = 'saved-picture';
  i.src = src;
  i.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:auto;z-index:2147483000;opacity:0;transition:opacity .5s';
  await i.decode();
  document.body.appendChild(i);
  i.getBoundingClientRect();
  i.style.opacity = 1;
}, dataURL(file));
const pct = (p) => `${p.diff_percentage.toFixed(2)}%`;

export async function setup(d) {
  resetWorkCopy();
  const ai = await connect(d);
  // Where the seat number is on the ticket before the change, as parts of its box.
  await ai.open('/ticket');
  const seat = await d.cf().evaluate(() => {
    const s = document.querySelector('#seat').getBoundingClientRect(), t = document.querySelector('.ticket').getBoundingClientRect();
    return {x: (s.left - t.left) / t.width, y: (s.top - t.top) / t.height, w: s.width / t.width, h: s.height / t.height};
  });
  must(await seatShown(d) === 1, 'the ticket starts with its seat number', seat);
  await ai.open('/');
  return {ai, seat};
}
export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally { d.prep.ai.close(); }
}

async function film(d) {
  const {ai, seat} = d.prep;
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14}); };
  const call = (s) => ({t: 'call', s});
  // Run a step at `f` of a line that is being spoken.
  const during = (id) => { const t = d.now(); return (f) => d.sleep(Math.max(0, t + d.sayDurs[id] * 1000 * f - d.now())); };
  const flick = async (title) => { d.sfx('tick'); await d.pill(title); await d.sleep(450); };

  // ── One small request.
  const vo1 = d.say('n1', {wait: false}), at1 = during('n1');
  await d.push('main', {from: '.list', scale: 1.05, ms: 2600});
  await at1(0.38);
  await d.label('.list', 'times are hard to read', {tone: 'warn', side: 'bottom'});
  await vo1;

  await d.clearLabels();
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  d.beat('agnt');
  const vo2 = d.say('n2', {wait: false});
  await show({t: 'user', s: 'make the times in tonight’s list bigger'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;

  // ── The baseline.
  d.beat('baseline');
  const vo3 = d.say('n3', {wait: false}), at3 = during('n3');
  await show(call('snapshot: baseline'));
  await at3(0.3);
  await ai.baseline(NAME, await ai.pictures('before', flick));
  await d.unpill();
  await show({t: 'ok', s: `${PAGES.length} pages saved`});
  await vo3;

  // ── The change, and the page it was meant for.
  await ai.open('/');
  d.beat('edit');
  const vo4 = d.say('n4', {wait: false}), at4 = during('n4');
  await show(call('Edit nightjar.css'), {t: 'err', s: '- .time { font-size: 24px }'}, {t: 'ok', s: '+ .time { font-size: 44px }'});
  await at4(0.25);
  edit(CHANGE);
  await ai.open('/');
  await d.label('.list', 'easy to read', {tone: 'good'});
  await vo4;

  // ── The same four pictures, compared.
  await d.clearLabels();
  d.beat('again');
  const vo5 = d.say('n5', {wait: false});
  await show(call('snapshot: compare'));
  const first = await ai.compare(NAME, await ai.pictures('after', flick));
  await d.unpill();
  const home = first.by['/'], ticket = first.by['/ticket'];
  // Both are under the default 1% threshold: agnt passes them, and names them.
  must(home.diff_percentage > 0.1, 'the home page is different', first);
  must(ticket.diff_percentage >= 0.45 && ticket.diff_percentage < 0.6, 'the voice says about half a percent of the ticket page', first);
  must(first.by['/visit'].diff_percentage === 0 && first.by['/join'].diff_percentage === 0, 'the other two pages did not change', first);
  must(ticket.diff_image_path && fs.existsSync(ticket.diff_image_path), 'agnt saved a difference picture of the ticket', ticket);
  await ai.open('/');
  await vo5;
  d.beat('report');
  const vo5b = d.say('n5b', {wait: false}), at5b = during('n5b');
  await show({t: 'ok', s: `Tonight  ${pct(home)}`});
  await d.label('.list', `${pct(home)} of this page changed`, {tone: 'good'});
  await at5b(0.33);
  await d.clearLabels();
  await ai.open('/ticket');
  must(await seatShown(d) === 0, 'the seat number is off the ticket', await seatShown(d));
  await show({t: 'err', s: `Your ticket  ${pct(ticket)}`}, {t: 'out', s: 'Getting here  0%'}, {t: 'out', s: 'Join  0%'});
  await d.label('.ticket', `${pct(ticket)} of this page changed`, {tone: 'bad', side: 'bottom'});
  await vo5b;

  // ── agnt's difference picture, over the page it belongs to.
  await d.clearLabels();
  d.beat('picture');
  const vo6 = d.say('n6', {wait: false}), at6 = during('n6');
  await picture(d, ticket.diff_image_path);
  await at6(0.35);
  await d.focus('.ticket', {scale: 1.2, ms: 900});
  await at6(0.62);
  await d.label('.facts .time >> nth=0', 'same style, bigger too', {tone: 'warn', side: 'bottom'});
  await vo6;
  await d.clearLabels();
  await d.cf().evaluate(() => document.querySelectorAll('.saved-picture').forEach((i) => i.remove()));
  await picture(d, ticket.baseline_image_path);
  d.beat('seat');
  const vo6b = d.say('n6b', {wait: false}), at6b = during('n6b');
  const t = await d.boxOf('.ticket');
  await d.label({x: t.x + t.width * seat.x, y: t.y + t.height * seat.y, width: t.width * seat.w, height: t.height * seat.h}, 'before: seat F12', {tone: 'info', side: 'bottom'});
  await at6b(0.28);
  await d.clearLabels();
  await d.cf().evaluate(() => document.querySelectorAll('.saved-picture').forEach((i) => { i.style.opacity = 0; }));
  await d.sleep(500);
  await d.label('.facts', 'now: no seat number', {tone: 'bad', side: 'bottom'});
  await vo6b;

  // ── The change, kept to one page.
  await d.clearLabels();
  await d.unfocus({ms: 600, wait: false});
  d.beat('fix');
  const vo7 = d.say('n7', {wait: false}), at7 = during('n7');
  await show(call('Edit nightjar.css'));
  await at7(0.28);
  await show({t: 'ok', s: '+ .time { font-size: 24px }'});
  await at7(0.62);
  await show({t: 'ok', s: '+ .row .time { font-size: 44px }'});
  edit(NARROW);
  await vo7;

  // ── Compared once more.
  d.beat('clean');
  const vo8 = d.say('n8', {wait: false});
  await show(call('snapshot: compare'));
  const last = await ai.compare(NAME, await ai.pictures('fixed', flick));
  await d.unpill();
  must(last.by['/'].diff_percentage > 0.1, 'the home page is still different', last);
  must(PAGES.slice(1).every(([u]) => last.by[u].diff_percentage === 0), 'the other three pages match the baseline', last);
  await ai.open('/ticket');
  must(await seatShown(d) === 1, 'the seat number is back on the ticket', await seatShown(d));
  await vo8;
  d.beat('back');
  const vo8a = d.say('n8a', {wait: false});
  await show({t: 'ok', s: 'Your ticket  0%'}, {t: 'ok', s: 'Getting here  0%'}, {t: 'ok', s: 'Join  0%'});
  await d.label('#seat', 'seat F12 is back', {tone: 'good', side: 'bottom'});
  await vo8a;
  await d.clearLabels();
  await ai.open('/');
  d.beat('only');
  const vo8b = d.say('n8b', {wait: false});
  await show({t: 'ok', s: `Tonight  ${pct(last.by['/'])}`});
  await d.label('.list', 'the only page that changed', {tone: 'good'});
  await vo8b;

  await d.clearLabels();
  await d.unhud();
  await d.lane(0, {ms: 600});
  const vo9 = d.say('n9', {wait: false, breathMs: 0});
  await d.push('main', {scale: 1.05, ms: 2400});
  await vo9;
  d.mark('tagline');
  await d.sleep(700);
}
