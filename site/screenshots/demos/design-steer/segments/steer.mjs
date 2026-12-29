// "Say it. See it. Ship it." (narrated, Lumen Studio). One take against the
// real agnt stack, with the scripted AI registered as a live agnt session:
//   1. the user clicks the plain features section in design mode and types a
//      steer into the dock's own field (a real design_chat, delivered)
//   2. the AI reads the request with its contract (PROXYLOG QUERY) and sends
//      two options through PROXY EXEC; both land in the slot, and design
//      mode's fit guard flags both as taller than the slot they replace
//   3. a second steer ("keep the height"); one option lands and passes
//   4. Ship this: the AI reads the ship event, writes its current_html into
//      the working copy's index.html, reloads, and design mode reports
//      "Matches preview"
// The take throws when the product does not say what the narration claims.
import fs from 'node:fs';
import path from 'node:path';
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {execJSON, proxylog, reload, waitFor} from './agnt.mjs';
import {startAssistant} from './assistant.mjs';

const demoDir = path.resolve(WORK, '..', '..', '..');
const F = [
  ['Magnetic joints', 'Three joints click into place at any angle and hold it. No knobs, no springs, no sag.'],
  ['Swap the shade', 'Dome, cone or drum. Each shade lifts off and the next one snaps on in a second.'],
  ['Tunable light', 'A 96 CRI engine that runs from 2200K at night to 5000K for detail work.'],
];
const num = (n, size) => `<div style="font:500 var(${size})/1 var(--display);color:var(--brass);margin-bottom:16px">0${n}</div>`;
const R1 = [
  {note: 'numbered columns', html: '<h2 class="features-title">Built to be rearranged</h2>' +
    F.map(([h, p], i) => `<div class="feature" style="border-top:1px solid var(--line);padding-top:24px">${num(i + 1, '--t-76')}<h3>${h}</h3><p>${p}</p></div>`).join('')},
  {note: 'heading left, list right', style: 'grid-template-columns:minmax(0,1fr) minmax(0,2fr);align-items:start',
    html: '<h2 class="features-title" style="grid-column:auto">Built to be rearranged</h2><div>' +
    F.map(([h, p], i) => `<div class="feature" style="display:grid;grid-template-columns:96px 1fr;gap:24px;padding:24px 0;border-top:1px solid var(--line)">${num(i + 1, '--t-44')}<div><h3>${h}</h3><p>${p}</p></div></div>`).join('') + '</div>'},
];
const R2 = {note: 'heading left, three across', style: 'grid-template-columns:minmax(0,1.15fr) repeat(3,minmax(0,1fr));align-items:start',
  html: '<h2 class="features-title" style="grid-column:auto;font-size:var(--t-28)">Built to be rearranged</h2>' +
  F.map(([h, p], i) => `<div class="feature" style="border-top:1px solid var(--brass);padding-top:16px">${num(i + 1, '--t-76')}<h3>${h}</h3><p>${p}</p></div>`).join('')};
const P1 = 'Make it editorial: big brass numerals, heading on the left';
const P2 = 'Heading left works. Keep all three across, same height';
const ORIGINAL = /<section id="features" class="features">[\s\S]*?<\/section>/;

const SEC = '#features:visible, [data-devtool-design-swap]:visible';
const DOCK = '.dock';
const INPUT = 'input[placeholder="Describe changes…"]';
const SHIP = 'button[aria-label="Ship this option"]';
const RESULT = '#__devtool-design-result .card';
// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
const LANE = 600;
const TOP = 24;

const appReady = () => !!document.querySelector('#finishes .swatch');
const place = (top) => {
  const el = [...document.querySelectorAll('#features, [data-devtool-design-swap]')].find((e) => e.getBoundingClientRect().height > 0);
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - top);
};
// agnt restores the scroll position a moment after a reload: wait it out.
const settle = async (d, wait = 1200) => {
  await d.sleep(wait);
  for (let i = 0; i < 5; i++) {
    await d.cf().evaluate(place, TOP);
    await d.sleep(400);
    const y = await d.cf().evaluate(() => document.querySelector('#features').getBoundingClientRect().top);
    if (Math.abs(y - TOP) < 4) return;
  }
  throw new Error('could not scroll the features section into place');
};
// Design mode centres the section it works on. In the lane's tall pane that
// leaves it low, and off the frame once the lane closes: bring it back up.
const home = async (d) => {
  const top = () => d.cf().evaluate(() => [...document.querySelectorAll('#features, [data-devtool-design-swap]')].find((e) => e.getBoundingClientRect().height > 0).getBoundingClientRect().top);
  for (let i = 0; i < 6; i++) {
    if (Math.abs(await top() - TOP) < 4) { if (i) await d.sleep(200); return; }
    await d.cf().evaluate(place, TOP);
    await d.sleep(120);
  }
  throw new Error(`the features section will not stay at the top of the frame: ${await top()}`);
};
const add = (d, o) => execJSON(d, `window.__devtool.design.addAlternative(${JSON.stringify(o.html)}, ${JSON.stringify({label: 'variation', note: o.note, style: o.style})})`);
const short = (s, n = 40) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const lastChat = async (d, pred) => waitFor(async () => {
  const es = await proxylog(d, {types: ['design_chat'], limit: 6});
  return es.map((e) => e.design_chat).filter((c) => c && pred(c)).pop();
}, 6000);

export async function setup(d) {
  resetWorkCopy();
  const ai = await startAssistant(d, demoDir, 'design-steer');
  await reload(d, appReady);
  await settle(d);
  const before = await d.snapshot({indicator: true});
  return {ai, before};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally { await d.prep.ai.stop(); }
}

async function film(d) {
  const cf = d.cf();
  const {before} = d.prep;
  const st = () => cf.evaluate(() => window.__devtool.design.getState());
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 18}); };
  const call = (s) => ({t: 'call', s});
  await cf.evaluate(() => window.scrollTo(0, 0)); // open on the lamp itself
  await d.sleep(150);

  // ── 0. Context first (this video is often seen alone), on a slow drift.
  const vo0 = d.say('n0', {wait: false}), in0 = cue(d, 'n0');
  await d.push('.hero', {scale: 1.04, ms: 3600}); // never a still frame
  await in0(0.34);
  await cf.evaluate((top) => window.scrollTo({top: document.querySelector('#features').getBoundingClientRect().top + window.scrollY - top, behavior: 'smooth'}), TOP);
  await d.sleep(900);
  await cf.evaluate(place, TOP);
  await d.focus('#features', {scale: 1.05, ms: 6000, wait: false});
  await vo0;

  // ── 1. Name agnt and design mode. Pick the section, say what you want.
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await vo1;
  const vo1a = d.say('n1a', {wait: false}), in1a = cue(d, 'n1a');
  await d.focus('#features', {scale: 1.05, ms: 1200, wait: false});
  await in1a(0.56);
  await cf.evaluate(() => window.__devtool.design.start());
  await d.sleep(1100);                        // let the camera land before aiming
  const sb = await d.box('#features');
  await d.click({x: Math.min(sb.x + sb.width * 0.7, 1700), y: Math.max(sb.y + 40, 40), width: 2, height: 2}, {ms: 600});
  await waitFor(() => cf.evaluate(() => window.__devtool.design.getState().hasSelection), 5000);
  await vo1a;
  d.beat('typing');
  const vo1b = d.say('n1b', {wait: false}), in1b = cue(d, 'n1b');
  await d.click(INPUT, {follow: true, scale: 1.7, ms: 500});
  await in1b(0.24);
  await d.page.keyboard.type(P1, {delay: 70});
  await vo1b;
  await d.page.keyboard.press('Enter');
  d.sfx('tick');

  // ── 2. The AI side: the request, with the page's rules attached.
  const c1 = await lastChat(d, (c) => c.message === P1);
  if (!c1) throw new Error('the typed steer never reached the proxy log');
  const vo2 = d.say('n2', {wait: false}), in2 = cue(d, 'n2');
  await d.unfocus({ms: 500, wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await home(d);
  const k = c1.constraints || {};
  await show({t: 'user', s: c1.message},
    call('read your message'));
  await in2(0.42);
  await show({t: 'out', s: `preserve  ${(k.preserve || []).slice(0, 3).join(', ')}`});
  await in2(0.74);
  await show({t: 'out', s: `vary      ${(k.vary || []).slice(0, 2).join(', ')}`});
  await d.frame([SEC, DOCK], {pad: 30, max: 1.6, ms: 700});
  await vo2;

  // The two ideas land first; what the fit guard measured shows as the voice gets to it.
  const vo3 = d.say('n3', {wait: false}), in3 = cue(d, 'n3');
  const flags = [];
  for (const o of R1) {
    await show(call(`design.addAlternative(<${o.note}>)`));
    const r = await add(d, o);
    if (!r.success) throw new Error(`${o.note} was refused: ${JSON.stringify(r)}`);
    d.sfx('pop');
    await d.sleep(900);
    await home(d);
    const s = await st();
    const tall = (s.fitIssues || []).find((f) => /^Height changes/.test(f));
    if (!tall) throw new Error(`${o.note}: expected the fit guard to flag its height, got ${JSON.stringify(s.fitIssues)}`);
    flags.push(tall);
    if (o === R1[1]) await in3(0.42);
    if (o === R1[1]) await show({t: 'warn', s: `flagged · ${short(tall.replace('Height changes ', 'height '), 38)}`});
    await d.frame([SEC, DOCK], {pad: 30, max: 1.6, ms: 500});
    // Say on the page what the fit guard measured (its own words are small).
    const hm = tall.match(/(\d+)\s*→\s*(\d+)\s*px/);
    // On the section below: the full-height slot has no room for a tag.
    if (o === R1[1]) await d.label('#configure', hm ? `pushed down ${hm[2] - hm[1]}px · slot ${hm[1]} → ${hm[2]}px` : 'pushed down · taller than its slot', {tone: 'bad', only: true});
    d.beat(o === R1[0] ? 'r1a' : 'r1b');
    if (o === R1[0]) await in3(0.2);
  }
  await vo3;

  // ── 3. Say so: keep the height.
  const vo4 = d.say('n4', {wait: false}), in4 = cue(d, 'n4');
  await d.clearLabels(); // the push-in would blow the tag up over the dock
  await d.click(INPUT, {follow: true, scale: 1.7, ms: 450});
  await d.page.keyboard.type(P2, {delay: 60});
  await in4(0.8);
  await d.page.keyboard.press('Enter');
  d.sfx('tick');
  const c2 = await lastChat(d, (c) => c.message === P2);
  if (!c2) throw new Error('the second steer never reached the proxy log');
  await show({t: 'note', s: ''}, {t: 'user', s: c2.message}, call(`design.addAlternative(<${R2.note}>)`));
  const r2 = await add(d, R2);
  if (!r2.success) throw new Error('round two was refused: ' + JSON.stringify(r2));
  d.sfx('pop');
  await d.sleep(450);
  await home(d);
  let s = await st();
  if ((s.fitIssues || []).length) throw new Error('round two was flagged: ' + s.fitIssues.join('; '));
  await d.clearLabels();
  await d.frame([SEC, DOCK], {pad: 30, max: 1.6, ms: 400});
  await vo4;
  d.beat('r2');
  const vo5 = d.say('n5', {wait: false}), in5 = cue(d, 'n5');
  await in5(0.84);
  await show({t: 'ok', s: 'accepted · fits its slot'});
  await d.label('#configure', 'fit guard · fits its slot', {tone: 'good', only: true});
  await vo5;
  await d.sleep(500);
  await d.clearLabels();

  // ── 4. Ship it from the dock.
  const vo6 = d.say('n6', {wait: false}), in6 = cue(d, 'n6');
  await in6(0.16);
  await d.click(SHIP, {ms: 400});
  d.beat('ship');
  const ev = await lastChat(d, (c) => c.intent === 'ship');
  if (!ev) throw new Error('no ship event reached the proxy log');
  const html = ev.current_html || ev.currentHTML;
  const file = path.join(WORK, 'index.html');
  const src = fs.readFileSync(file, 'utf8');
  if (!ORIGINAL.test(src)) throw new Error('index.html: features section not found');
  fs.writeFileSync(file, src.replace(ORIGINAL, () => html));
  await show({t: 'note', s: ''}, call('read your choice'));
  await in6(0.6);
  await show(call('Edit lumen/index.html'),
    {t: 'err', s: '- <h2 class="features-title">Built to…'},
    {t: 'ok', s: '+ <section … grid-template-columns:…1.15fr…'},
    {t: 'ok', s: '+   <div …color:var(--brass)">01</div>'});
  await vo6;
  const vo7 = d.say('n7', {wait: false});
  await show(call('reload the page'));
  await reload(d, appReady);
  await settle(d, 700);
  const verified = await waitFor(async () => {
    const t = await cf.locator(RESULT).first().textContent().catch(() => '');
    return /Matches preview/.test(t) ? t : null;
  }, 8000);
  if (!verified) throw new Error('design mode did not report "Matches preview" after the reload');
  d.sfx('chime');
  await home(d);
  await d.unhud();
  await d.lane(0, {ms: 600});
  await home(d);
  await d.focus(RESULT, {pad: 40, ms: 650});
  d.beat('verified');
  await vo7;
  await d.frame(['#features', RESULT], {pad: 24, max: 1.15, ms: 600});
  await d.sleep(150);

  // ── Payoff: the same section, before and after, in one wipe.
  await cf.locator(RESULT).first().evaluate((el) => { el.style.display = 'none'; }).catch(() => {});
  await d.unfocus({ms: 500});
  await home(d);
  d.beat('wipe');
  const vo8 = d.say('n8', {wait: false});
  await d.wipe(before, {labels: ['Before', 'Two sentences later'], subject: '#features', to: 0.5, ms: 1300});
  await d.sleep(1600);
  await d.wipe(null, {ms: 1100});
  await d.focus('#features', {scale: 1.05, ms: 5200, wait: false}); // slow push to the end
  await vo8;
  // The tagline's start lands on the last shot; the cut to the card is the
  // pause before "Ship it."
  const vo9 = d.say('n9a', {wait: false, breathMs: 0});
  await vo9;
  d.mark('tagline'); // endAt cuts here: a hesitation, not a teardown-length pause
  await d.sleep(600);
}
