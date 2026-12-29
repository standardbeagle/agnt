// "Click anything. Pick a favorite." (narrated, Rookery Bread). One take
// against the real agnt stack, with the scripted AI registered as a live agnt
// session. Three components, one click each in design mode:
//   1. a stat card: agnt's three instant options for a number
//   2. a price card: agnt's four instant restyles
//   3. Saturday's bake: the same four, and the AI (which got the click as a
//      design_state) adds two layouts of its own through PROXY EXEC
// Then Ship this: the AI writes the ship event's current_html into the working
// copy's index.html, reloads, and design mode reports "Matches preview".
// The take throws when the product does not offer what the narration counts.
import fs from 'node:fs';
import path from 'node:path';
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {execJSON, proxylog, reload, waitFor} from '../../design-steer/segments/agnt.mjs';
import {startAssistant} from '../../design-steer/segments/assistant.mjs';

const demoDir = path.resolve(WORK, '..', '..', '..');

// What agnt must offer for each click, in order. The narration names these.
const STAT = ['Value first', 'Change first', 'Compact row'];
const RESTYLES = ['Compact', 'Spacious', 'Emphasis', 'Elevated'];
const DESIGNS = 13; // 3 + 4 + 4 built in, 2 from the AI: said in n9

const LOAVES = [
  ['porridge', 'Oat porridge', 'Soft inside, dark crust', '$8'],
  ['batard', 'Country batard', 'The one we eat at home', '$7'],
  ['rye', 'Seeded rye', 'Keeps until Thursday', '$9'],
  ['focaccia', 'Tomato focaccia', 'Gone by ten, usually', '$6'],
];
const H2 = 'This Saturday’s bake';
const BTN = '<a class="btn" href="#">Save me a loaf</a>';
const AI = [
  {name: 'Menu board', note: 'Menu board — big names and prices, read from across the room',
    style: 'background:var(--ink);color:var(--card);display:grid;grid-template-columns:330px 1fr;column-gap:40px;align-items:center',
    html: `<div><h2 style="font-size:36px;color:var(--accent);margin-bottom:24px">${H2}</h2>${BTN}</div><div>` +
      LOAVES.map(([art, n, s, p], i) => `<div style="display:flex;align-items:center;gap:12px;padding:8px 0${i ? ';border-top:2px dotted var(--rule)' : ''}">` +
        `<img src="art/${art}.svg" alt="" style="width:64px;height:46px;background:var(--card);border-radius:10px;padding:4px">` +
        `<b style="font:28px/1 var(--display)">${n}</b><span>${s}</span><b style="margin-left:auto;font:28px/1 var(--display);color:var(--accent)">${p}</b></div>`).join('') + '</div>'},
  {name: 'Loaf by loaf', note: 'Loaf by loaf — each bread gets its own spot, drawing first',
    style: '',
    html: `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:24px"><h2>${H2}</h2>${BTN}</div>` +
      '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:24px">' +
      LOAVES.map(([art, n, s, p]) => `<div><img src="art/${art}.svg" alt="" style="display:block;width:100%;height:124px;background:var(--sack);border-radius:10px;padding:12px">` +
        `<h3 style="font-size:20px;margin-top:12px">${n}</h3><p style="font-size:14px">${s}</p><b>${p}</b></div>`).join('') + '</div>'},
];
const ORIGINAL = /<div class="bake" id="bake">[\s\S]*?<\/ul>[\s\S]*?<\/div>/;

const SWAP = '[data-devtool-design-swap]:visible';
const BAKE = '#bake:visible, [data-devtool-design-swap]:visible';
const DOCK = '.dock';
const TAG = '.ring-tag'; // names the option above the element
const NEXT = 'button[aria-label="Next alternative"]';
const PREV = 'button[aria-label="Previous alternative"]';
const SHIP = 'button[aria-label="Ship this option"]';
const CLOSE = 'button[aria-label="Close design panel"]';
const RESULT = '#__devtool-design-result .card';
const LANE = 600;
const BAKE_TOP = 40;

const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
const appReady = () => document.querySelectorAll('#bake img').length >= 4 && document.fonts.status === 'loaded';
const state = (d) => d.cf().evaluate(() => window.__devtool.design.getState());

// Scroll so that `sel` (or the option standing in for it) sits `top` px down.
const scrollTo = (d, sel, top, smooth) => d.cf().evaluate(([s, t, sm]) => {
  const el = [...document.querySelectorAll(`${s}, [data-devtool-design-swap]`)].find((e) => e.getBoundingClientRect().height > 0);
  window.scrollTo({top: el.getBoundingClientRect().top + window.scrollY - t, behavior: sm ? 'smooth' : 'instant'});
}, [sel, top, !!smooth]);
const topOf = (d, sel) => d.cf().evaluate((s) => [...document.querySelectorAll(`${s}, [data-devtool-design-swap]`)]
  .find((e) => e.getBoundingClientRect().height > 0).getBoundingClientRect().top, sel);
const settle = async (d, sel, top) => {
  for (let i = 0; i < 12; i++) {
    if (Math.abs(await topOf(d, sel) - top) < 3) return;
    await scrollTo(d, sel, top);
    await d.sleep(150);
  }
  throw new Error(`${sel} will not stay ${top}px from the top: ${await topOf(d, sel)}`);
};

// One click in design mode on the component's own edge (its children are
// elements too). Returns once agnt's options are up, checked by name.
async function pick(d, sel, names) {
  await d.cf().evaluate(() => window.__devtool.design.start());
  await d.sleep(350);
  const b = await d.box(sel);
  await d.click({x: b.x + b.width - 18, y: b.y + 16, width: 2, height: 2}, {ms: 650});
  const s = await waitFor(async () => { const x = await state(d); return x.hasSelection ? x : null; }, 5000);
  if (!s) throw new Error(`the click on ${sel} selected nothing`);
  const got = await d.cf().locator('.dock .dots .dot.instant').evaluateAll((ds) => ds.map((x) => x.title.split(' · ')[1]));
  if (got.join() !== names.join() || s.instantCount !== names.length) throw new Error(`${sel}: expected ${names.join(', ')}; agnt offered ${got.join(', ') || 'nothing'}`);
  if (s.currentName !== names[0]) throw new Error(`${sel}: ${s.currentName} is showing, not ${names[0]}`);
  await clean(d, names[0]);
  return s;
}
// The options the film shows must be ones agnt itself does not object to.
async function clean(d, name) {
  const s = await state(d);
  if (s.currentName !== name) throw new Error(`expected ${name} on screen, got ${s.currentName}`);
  const flags = [...(s.fitIssues || []), ...(s.contentChanges || [])];
  if (flags.length) throw new Error(`${name} was flagged: ${flags.join('; ')}`);
}
async function step(d, button, name) {
  await d.click(button, {ms: 260});
  await clean(d, name);
}
async function close(d) {
  await d.click(CLOSE, {ms: 350});
  await d.sleep(250);
}

export async function setup(d) {
  resetWorkCopy();
  const ai = await startAssistant(d, demoDir, 'component-designs');
  await reload(d, appReady);
  await d.sleep(1200); // agnt restores the scroll position a moment after a reload
  await settle(d, '#bake', BAKE_TOP);
  const before = await d.snapshot({indicator: true});
  await d.cf().evaluate(() => window.scrollTo(0, 0));
  await d.sleep(300);
  return {ai, before};
}

export default async function run(d) {
  try { await film(d); } finally { await d.prep.ai.stop(); }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {pos: 'lane', maxLines: 18}); };
  const call = (s) => ({t: 'call', s});
  let designs = 0;

  // ── 0. What we are looking at, on a slow drift.
  const vo0 = d.say('n0', {wait: false}), in0 = cue(d, 'n0');
  await d.push('.hero', {scale: 1.05, ms: 3600});
  await in0(0.5);
  await scrollTo(d, '#plans', 40, true);
  await in0(0.74);
  await scrollTo(d, '#bake', BAKE_TOP, true);
  await vo0;

  // ── 1. agnt, and what design mode does.
  const vo1 = d.say('n1', {wait: false});
  await scrollTo(d, '#numbers', 90, true);
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo1;
  const vo1a = d.say('n1a', {wait: false});
  await settle(d, '#numbers', 90);
  await d.focus('#numbers', {scale: 1.12, ms: 5000, wait: false});
  await vo1a;

  // ── 2. A number: three options, there at once.
  const vo2 = d.say('n2', {wait: false}), in2 = cue(d, 'n2');
  await d.unfocus({ms: 500});
  await in2(0.2);
  designs += (await pick(d, '.stat:nth-child(3)', STAT)).instantCount;
  d.beat('stat');
  await d.frame([TAG, SWAP, DOCK], {pad: 40, max: 1.9, ms: 700});
  await vo2;
  d.beat('stat-steps');
  const vo3 = d.say('n3', {wait: false}), in3 = cue(d, 'n3');
  await in3(0.3);
  await step(d, NEXT, STAT[1]);
  await in3(0.68);
  await step(d, NEXT, STAT[2]);
  await vo3;
  await d.unfocus({ms: 450});
  await close(d);

  // ── 3. A price: a different kind of thing, so a different set.
  const vo4 = d.say('n4', {wait: false}), in4 = cue(d, 'n4');
  await scrollTo(d, '#plans', 24, true);
  await d.sleep(700);
  await settle(d, '#plans', 24);
  designs += (await pick(d, '.plan:nth-child(3)', RESTYLES)).instantCount;
  d.beat('plan');
  await d.frame([TAG, SWAP, DOCK], {pad: 40, max: 1.6, ms: 600});
  await vo4;
  const vo4a = d.say('n4a', {wait: false}), in4a = cue(d, 'n4a');
  await in4a(0.2);
  await step(d, NEXT, RESTYLES[1]);
  await in4a(0.46);
  d.beat('restyles');
  await step(d, NEXT, RESTYLES[2]);
  await in4a(0.74);
  await step(d, NEXT, RESTYLES[3]);
  await vo4a;
  await d.unfocus({ms: 450});
  await close(d);

  // ── 4. Saturday's bake: the same four, and the click went to the AI too.
  const vo5 = d.say('n5', {wait: false}), in5 = cue(d, 'n5');
  await scrollTo(d, '#bake', BAKE_TOP, true);
  await d.sleep(700);
  await settle(d, '#bake', BAKE_TOP);
  const clickAt = d.now();
  designs += (await pick(d, '#bake', RESTYLES)).instantCount;
  d.beat('bake');
  await in5(0.62);
  await step(d, NEXT, RESTYLES[1]);
  await in5(0.76);
  await step(d, NEXT, RESTYLES[2]);
  await in5(0.9);
  await step(d, NEXT, RESTYLES[3]);
  await vo5;

  const req = await waitFor(async () => (await proxylog(d, {types: ['design_state'], limit: 6}))
    .map((e) => e.design_state).filter((s) => s && /loaves/.test(s.original_html || '')).pop(), 6000);
  if (!req) throw new Error('the click on the bake never reached the proxy log');
  const sent = d.prep.ai.events.filter((e) => /design_state/.test(JSON.stringify(e.type || '')));
  if (sent.length < 3) throw new Error(`three clicks, but the AI session was sent ${sent.length} design requests`);
  const k = req.scheme || {};
  const colours = (k.palette || []).length, fonts = (k.fontFamilies || k.font_families || []).length;
  if (!colours || fonts !== 2) throw new Error('the request should carry the palette and the two fonts: ' + JSON.stringify(k).slice(0, 300));
  const vo6 = d.say('n6', {wait: false}), in6 = cue(d, 'n6');
  await d.lane(LANE, {fit: 'scale'});
  await settle(d, '#bake', BAKE_TOP);
  await show(call('read your click'), {t: 'out', s: H2});
  await in6(0.55);
  await show({t: 'out', s: `${colours} page colors`}, {t: 'out', s: `${fonts} page fonts`});
  await vo6;

  const vo7 = d.say('n7', {wait: false}), in7 = cue(d, 'n7');
  await show(call('design.addAlternatives(2)'));
  const r = await execJSON(d, `window.__devtool.design.addAlternatives(${JSON.stringify(AI.map((o) => ({...o, label: 'variation'})))})`);
  if (r.added !== AI.length) throw new Error('not every AI option landed: ' + JSON.stringify(r));
  d.sfx('pop');
  const s7 = await state(d);
  if (s7.agentCount !== AI.length || s7.instantCount !== RESTYLES.length) throw new Error(`expected 4 built-in and 2 AI options in one list, got ${JSON.stringify(s7)}`);
  designs += s7.agentCount;
  if (designs !== DESIGNS) throw new Error(`the narration says ${DESIGNS} designs; the take saw ${designs}`);
  await show({t: 'ok', s: '2 added to your list'});
  console.log(`  AI options landed ${Math.round(d.now() - clickAt)}ms after the click`);
  await d.frame([DOCK], {pad: 60, max: 1.5, ms: 600});
  await in7(0.27);
  await d.frame([BAKE, DOCK], {pad: 24, max: 1.4, ms: 500});
  await in7(0.4);
  await step(d, NEXT, AI[0].name);
  d.beat('board');
  await in7(0.72);
  await step(d, NEXT, AI[1].name);
  d.beat('loaves');
  await vo7;

  // ── 5. Ship the menu board.
  const vo8 = d.say('n8', {wait: false}), in8 = cue(d, 'n8');
  await step(d, PREV, AI[0].name);
  await in8(0.32);
  await d.click(SHIP, {ms: 400});
  d.beat('ship');
  const ev = await waitFor(async () => (await proxylog(d, {types: ['design_chat'], limit: 6}))
    .map((e) => e.design_chat).filter((c) => c && c.intent === 'ship').pop(), 6000);
  if (!ev) throw new Error('no ship event reached the proxy log');
  const file = path.join(WORK, 'index.html');
  const src = fs.readFileSync(file, 'utf8');
  if (!ORIGINAL.test(src)) throw new Error('index.html: the bake panel was not found');
  fs.writeFileSync(file, src.replace(ORIGINAL, () => ev.current_html));
  await show({t: 'note', s: ''}, call('read your choice'), {t: 'out', s: AI[0].name});
  await in8(0.68);
  await show(call('Edit index.html'), {t: 'err', s: '- <ul class="loaves">'}, {t: 'ok', s: '+ <h2 …>This Saturday’s bake</h2>'});
  await vo8;

  const vo9 = d.say('n8a', {wait: false});
  await show(call('reload the page'));
  await d.unfocus({ms: 300, wait: false});
  await reload(d, appReady);
  await d.sleep(700);
  await settle(d, '#bake', BAKE_TOP);
  const ok = await waitFor(async () => /Matches preview/.test(await d.cf().locator(RESULT).first().textContent().catch(() => '')), 8000);
  if (!ok) throw new Error('design mode did not report "Matches preview" after the reload');
  d.sfx('chime');
  await d.unhud();
  await d.lane(0, {ms: 600});
  await settle(d, '#bake', BAKE_TOP);
  await d.focus(RESULT, {pad: 40, ms: 650});
  d.beat('verified');
  await vo9;

  // ── Payoff: before and after in one wipe.
  await d.cf().locator(RESULT).first().evaluate((el) => { el.style.display = 'none'; });
  await d.unfocus({ms: 500});
  await settle(d, '#bake', BAKE_TOP);
  await d.moveTo(1890, 940, {ms: 300}); // off the section
  d.beat('wipe');
  const vo10 = d.say('n9', {wait: false});
  await d.wipe(d.prep.before, {labels: ['Before', 'Your pick'], subject: '#bake', to: 0.5, ms: 1300});
  await d.sleep(1500);
  await d.wipe(null, {ms: 1100});
  await d.focus('#bake', {scale: 1.06, ms: 5200, wait: false});
  await vo10;
  await d.say('n10a', {wait: false, breathMs: 0});
  d.mark('tagline'); // endAt cuts here
  await d.sleep(600);
}
