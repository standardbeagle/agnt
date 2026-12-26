// Drag until it breaks, then recheck until it fits (narrated), on Orbit
// Arcade. Everything on screen is agnt's own responsive workbench:
//   - a real mouse drag on the frame's edge handle from 1440 to 375; the
//     hatched spill grows out of the device edge on every frame;
//   - the numbered causes and the equation under the meter (their px plus any
//     unexplained remainder add up to the headline);
//   - "Preview fix" on cause 1 applies that cause's relaxation live and the
//     spill shrinks by the cause's px (asserted);
//   - "Send to AI" is clicked on camera; the lane prints the
//     responsive_request the AI really received (PROXYLOG QUERY, the MCP
//     proxylog path); the AI edits styles.css in the live copy and the dev
//     server hot-reloads the stylesheet (no page reload, so the workbench
//     keeps its old measurement);
//   - "Recheck 375px" measures again at the sent width: the spill retracts to
//     zero and the headline compares with what was sent;
//   - a second drag proves every stop fits (asserted at each stop).
// Narrated numbers are asserted against the live measurement.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {state, settle, wcam, chromeBox, union, dragThrough, proxylog, causeName, zclick, indicator,
  reloadPage, resetStyles, stylesPath, applyPhoneFix} from '../../../showcase/orbit-arcade/responsive-kit.mjs';

const demoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const R = (k) => `[data-agnt-resp="${k}"]`;

// A narration line that plays while the script acts. Its hold is caught, so a
// take that throws reports its own error instead of the hold's rejection.
// `await line.at('phrase')` holds until the voice gets to that phrase (by its
// place in the text), so a result lands with its words.
const LINES = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).narration.segments.map((s) => [s.id, s.text]));
const pauses = (s) => [...s.matchAll(/<#([\d.]+)#>/g)].reduce((a, m) => a + Number(m[1]), 0);
const weight = (s) => { const t = s.replace(/<#[\d.]+#>/g, ''); return t.length + 5 * (t.match(/[.?!]/g) || []).length + 2 * (t.match(/,/g) || []).length; };
const sayOver = (d, id, o = {}) => {
  const t0 = Date.now();
  const p = d.say(id, {wait: false, ...o});
  p.catch(() => {});
  p.at = (phrase, leadMs = 150) => {
    const text = LINES[id], i = text.indexOf(phrase);
    if (i < 0) throw new Error(`${id} never says "${phrase}"`);
    const head = text.slice(0, i), sec = pauses(head) + (d.sayDurs[id] - pauses(text)) * weight(head) / weight(text);
    return d.sleep(Math.max(0, t0 + sec * 1000 - leadMs - Date.now()));
  };
  return p;
};

export async function setup(d) {
  resetStyles(demoDir);
  await reloadPage(d);
  await indicator(d, false);
  await d.page.evaluate(() => { window.__devtool_responsive.open(); window.__devtool_responsive.setWidth(1440); });
  await settle(d);
  await d.sleep(600);
}

export default async function run(d) {
  // A failed assertion is printed before the pending voice holds reject.
  try { await take(d); } catch (e) { console.error('  TAKE FAILED:', e && e.stack || e); throw e; }
}

async function take(d) {
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 16}); };
  const call = (s) => ({t: 'call', s});

  // 0s — a desktop page that fits; the cursor is already heading for the edge.
  let st = await state(d);
  if (st.overflow !== 0) throw new Error(`the lobby should fit at ${st.width}px, overflow ${st.overflow}`);
  // Context first (this video is often seen alone), on a slow drift.
  const {width: VW, height: VH} = d.viewport;
  const vo0 = d.say('n0', {wait: false});
  await wcam(d, {x: VW * 0.03, y: VH * 0.03, width: VW * 0.94, height: VH * 0.94}, {ms: Math.round(d.sayDurs.n0 * 1000)});
  await vo0;
  // Name agnt and responsive mode; the drag starts as the line reaches it.
  const vo1 = sayOver(d, 'n1');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3900, sfx: false});
  await wcam(d, null, {ms: 3000});
  await vo1;
  const vo1b = sayOver(d, 'n1b');
  await vo1b.at('and just pull', 900);                  // the cursor reaches the edge as the voice says pull
  let vo2;
  const next = (async () => { await vo1b; vo2 = sayOver(d, 'n2'); })();
  let firstBreak = true;
  st = await dragThrough(d, [1024, 768, 600, 414, 375], {pause: 520, glideMs: 900, onStop: async (s) => {
    d.sfx('tick');
    if (firstBreak && s.live && s.live.overflow > 0) { firstBreak = false; d.beat('first-break'); }
  }});
  await next;
  await vo2;
  st = await settle(d);
  d.mark('spill-max');
  d.beat('settled');
  if (st.width !== 375 || st.pageWidth !== 1140 || st.causes.length !== 6 || st.overflow !== 765) {
    throw new Error(`narration says 375 / 1140 / six causes / 765, measured ${st.width} / ${st.pageWidth} / ${st.causes.length} / ${st.overflow}`);
  }
  await d.hideCursor();
  const broken = await d.snapshot();

  // The diagnosis: headline + meter + the cause cards, pushed in.
  const head = await chromeBox(d, R('headline'));
  const cards = await chromeBox(d, '[data-cause-callout="1"]');
  const vo3 = d.say('n3', {wait: false});
  await wcam(d, union({...head, width: head.width * 0.72}, cards, await chromeBox(d, '[data-cause-callout="3"]')), {ms: 1000});
  await vo3;

  // Preview the top cause's fix: the spill shrinks by its px.
  const c1 = st.causes.find((c) => c.n === 1);
  d.beat('preview');
  const vo4 = sayOver(d, 'n4');
  // Camera 1 for the click: pushed in, the toggle's focus scrolls the stage
  // sideways and crops the card it is on.
  await wcam(d, null, {ms: 800});
  await vo4.at('So you turn', 100);
  await zclick(d, `[data-cause-callout="1"] ${R('preview-fix')}`);
  await d.sleep(900);
  const sp = await state(d);
  if (!sp.preview || Math.abs((st.overflow - sp.preview.overflow) - c1.savesPx) > 3) {
    throw new Error(`preview of cause 1 should save ${c1.savesPx}px: ${JSON.stringify(sp.preview)}`);
  }
  await vo4;
  await zclick(d, `[data-cause-callout="1"] ${R('preview-fix')}`, {ms: 240, after: 100});   // off again: send the page as it is

  // Hand it over, on camera.
  d.beat('send');
  const vo5 = sayOver(d, 'n5');
  await d.hideCursor();
  await wcam(d, null, {ms: 900});
  await vo5.at("So it's one click", 500);
  await d.click(`${R('primary')}[data-mode="send"]`, {frame: 'chrome', ms: 700});
  await vo5;

  // The AI's side, in a lane on the right (the device and the causes stay in view).
  await d.hideCursor();
  await d.lane(620, {ms: 700, reflow: false, side: 'right'});
  const vo6 = sayOver(d, 'n6');
  await show({t: 'user', s: 'make the lobby work on a phone'}, call('read your request'));
  const [e] = await proxylog(d, {types: ['responsive_request'], limit: 1});
  const rq = e && e.responsive_request;
  if (!rq || rq.width !== 375 || rq.overflow !== st.overflow) throw new Error('responsive_request did not carry the sent width: ' + JSON.stringify(rq && {w: rq.width, o: rq.overflow}));
  await vo6.at('It gets the widths');
  await show({t: 'warn', s: `${rq.width}px · page ${rq.page_width}px · ${rq.causes.length} causes`});
  await vo6.at('and the exact parts');
  for (const c of rq.causes.slice(0, 3)) {
    await show({t: 'out', s: `${c.n} ${causeName(c)}  −${c.savesPx}px`});
    await d.sleep(500);
  }
  await vo6.at('So it lets the games');
  applyPhoneFix(stylesPath(demoDir));
  await show({t: 'note', s: ''}, call('Edit app/styles.css'),
    {t: 'ok', s: '+ .main { min-width: 0 }'},
    {t: 'ok', s: '~ #game-grid auto-fill, 240px'});
  await vo6.at('and it lets the leaderboard');
  await show({t: 'ok', s: '− table min-width: 720px'});
  await vo6.at('two breakpoints');
  await show({t: 'ok', s: '+ @media (max-width: 900px)'}, {t: 'ok', s: '+ @media (max-width: 600px)'});
  // The dev server swaps the stylesheet; wait until the framed page has it.
  await d.cf().waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth + 1, undefined, {timeout: 8000});
  await show({t: 'note', s: 'styles.css hot-reloaded'});
  await vo6;
  await d.unhud();
  await d.lane(0, {ms: 500});

  // Recheck at the sent width: the spill retracts to zero.
  d.beat('recheck');
  const vo7 = d.say('n7', {wait: false});
  await d.click(`${R('primary')}[data-mode="recheck"]`, {frame: 'chrome', ms: 700});
  await d.sleep(500);
  st = await settle(d);
  if (st.width !== 375 || st.overflow !== 0 || !st.lastSent || st.lastSent.outcome !== 'fixed') {
    throw new Error(`recheck did not verify: ${JSON.stringify({w: st.width, o: st.overflow, sent: st.lastSent})}`);
  }
  d.sfx('chime');
  await vo7;
  await d.hideCursor();
  d.beat('fixed');
  const vo8 = d.say('n8', {wait: false});
  const h2 = await chromeBox(d, R('headline'));
  await wcam(d, {x: h2.x, y: h2.y - 10, width: Math.min(h2.width, 1300), height: 420}, {ms: 900});
  await vo8;
  await wcam(d, null, {ms: 600});

  // Proof by the same gesture: every stop fits.
  const vo9 = d.say('n9', {wait: false});
  await dragThrough(d, [1024, 375], {pause: 500, glideMs: 1500, onStop: async (s) => {
    d.sfx('tick');
    if (s.live && s.live.overflow > 0) throw new Error(`re-drag: ${s.width}px still spills ${s.live.overflow}px`);
  }});
  st = await settle(d);
  if (st.overflow !== 0) throw new Error('re-drag ended with overflow ' + st.overflow);
  await vo9;
  await d.hideCursor();
  // The tagline starts over the before/after wipe; the cut to the card is
  // the pause before "fits."
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.wipe(broken, {labels: [`BEFORE · ${765}px sideways scroll`, 'AFTER · fits at 375px'], ms: 1000, to: 0.5});
  await d.sleep(250);
  await d.wipe(null, {ms: 700});
  await wcam(d, {x: VW * 0.2, y: VH * 0.04, width: VW * 0.6, height: VH * 0.82}, {ms: Math.max(400, Math.round(d.sayDurs.n10a * 1000) - 2100)});
  await vo10;
  d.mark('tagline');
  await d.sleep(700);
}
