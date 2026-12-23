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
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {state, settle, wcam, chromeBox, union, dragThrough, proxylog, causeName, zclick, indicator,
  reloadPage, resetStyles, stylesPath, applyPhoneFix} from '../../../showcase/orbit-arcade/responsive-kit.mjs';

const demoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const R = (k) => `[data-agnt-resp="${k}"]`;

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
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await wcam(d, null, {ms: 800});
  await d.sleep(Math.max(900, d.sayDurs.n1 * 1000 - 3400));
  const vo2 = (async () => { await vo1; return d.say('n2', {wait: false}); })();
  let firstBreak = true;
  st = await dragThrough(d, [1024, 768, 600, 414, 375], {pause: 380, glideMs: 520, onStop: async (s) => {
    d.sfx('tick');
    if (firstBreak && s.live && s.live.overflow > 0) { firstBreak = false; d.beat('first-break'); }
  }});
  await (await vo2);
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
  const spill = await chromeBox(d, R('spill'));
  d.beat('preview');
  const vo4 = d.say('n4', {wait: false});
  await wcam(d, union(await chromeBox(d, '[data-cause-callout="1"]'), {...spill, height: Math.min(spill.height, 420)}), {ms: 800});
  await zclick(d, `[data-cause-callout="1"] ${R('preview-fix')}`);
  await d.sleep(900);
  const sp = await state(d);
  if (!sp.preview || Math.abs((st.overflow - sp.preview.overflow) - c1.savesPx) > 3) {
    throw new Error(`preview of cause 1 should save ${c1.savesPx}px: ${JSON.stringify(sp.preview)}`);
  }
  await d.sleep(500);
  await zclick(d, `[data-cause-callout="1"] ${R('preview-fix')}`, {after: 200});   // off again: send the page as it is
  await vo4;

  // Hand it over, on camera.
  d.beat('send');
  const vo5 = d.say('n5', {wait: false});
  await d.hideCursor();
  await wcam(d, null, {ms: 600});
  await d.click(`${R('primary')}[data-mode="send"]`, {frame: 'chrome', ms: 700});
  await d.sleep(700);
  await vo5;

  // The AI's side, in a lane on the right (the device and the causes stay in view).
  await d.hideCursor();
  await d.lane(620, {ms: 700, reflow: false, side: 'right'});
  const vo6 = d.say('n6', {wait: false});
  await show({t: 'user', s: 'make the lobby work on a phone'}, call('proxylog responsive_request'));
  const [e] = await proxylog(d, {types: ['responsive_request'], limit: 1});
  const rq = e && e.responsive_request;
  if (!rq || rq.width !== 375 || rq.overflow !== st.overflow) throw new Error('responsive_request did not carry the sent width: ' + JSON.stringify(rq && {w: rq.width, o: rq.overflow}));
  await d.sleep(300);
  await show({t: 'warn', s: `${rq.width}px · page ${rq.page_width}px · ${rq.causes.length} causes`});
  for (const c of rq.causes.slice(0, 3)) {
    await show({t: 'out', s: `${c.n} ${causeName(c)}  −${c.savesPx}px`});
    await d.sleep(220);
  }
  applyPhoneFix(stylesPath(demoDir));
  await show({t: 'note', s: ''}, call('Edit app/styles.css'),
    {t: 'ok', s: '+ .main { min-width: 0 }'},
    {t: 'ok', s: '~ #game-grid auto-fill, 240px'},
    {t: 'ok', s: '− table min-width: 720px'},
    {t: 'ok', s: '+ @media (max-width: 900px)'},
    {t: 'ok', s: '+ @media (max-width: 600px)'});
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
  await dragThrough(d, [1024, 375], {pause: 250, glideMs: 700, onStop: async (s) => {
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
}
