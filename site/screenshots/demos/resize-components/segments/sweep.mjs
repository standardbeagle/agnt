// Every width, component by component (narrated), on Orbit Arcade. Where
// drag-resize is one width and one gesture, this film is the breakpoint
// sweep and the components behind it, all in agnt's own responsive workbench:
//   - "Check all widths" measures the live page at every preset: 5 of 6 break;
//   - the 375 result opens that width; the cause cards name the components
//     (the party rail row, the game grid, the leaderboard table) and each
//     card's "Preview fix" is stacked live: the spill shrinks with each one
//     (asserted), and still does not reach zero (asserted) — previews are
//     diagnosis, not the fix;
//   - "Send to AI" on camera; the lane prints the responsive_request the
//     AI received (PROXYLOG QUERY) and the per-component edit it makes to the
//     live copy's styles.css, which the dev server hot-reloads;
//   - "Check all widths" again: ten widths now (both sides of the two new
//     breakpoints), all fit (asserted), and the sweep lands back on the sent
//     width, where the workbench verifies the fix against what was sent.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {state, settle, wcam, chromeBox, union, proxylog, causeName, zclick, indicator,
  reloadPage, resetStyles, stylesPath, applyPhoneFix} from '../../../showcase/orbit-arcade/responsive-kit.mjs';

const demoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const R = (k) => `[data-agnt-resp="${k}"]`;

// Wait for a sweep started by a click to finish; returns the result rows.
async function sweepRows(d, timeout = 20000) {
  const t0 = Date.now();
  await d.sleep(300);
  for (;;) {
    const r = await d.page.evaluate(() => {
      const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
      const pane = root.querySelector('[data-agnt-resp="sweep-results"]');
      if (!pane || pane.style.display === 'none' || /Checking/.test(pane.textContent)) return null;
      return [...pane.querySelectorAll('[data-agnt-resp="sweep-row"]')].map((b) => b.textContent);
    });
    if (r) return r.map((t) => ({width: parseInt(t, 10), fits: /fits/.test(t), text: t}));
    if (Date.now() - t0 > timeout) throw new Error('sweep never finished');
    await d.sleep(100);
  }
}

// The sweep's result chips, with the summary line above them.
async function chipsBox(d) {
  const first = await chromeBox(d, `${R('sweep-row')} >> nth=0`);
  const last = await chromeBox(d, `${R('sweep-row')} >> nth=-1`);
  const u = union(first, last);
  return {x: u.x - 20, y: u.y - 70, width: u.width + 40, height: u.height + 90};
}

// "Check all widths" is the primary button when there is nothing else to do,
// and a separate toolbar button otherwise.
async function sweepButton(d) {
  const primary = `${R('primary')}[data-mode="sweep"]`;
  return (await d.page.locator(primary).count()) ? primary : R('sweep');
}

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

  // 0s — the desktop fits. Check every width.
  let st = await state(d);
  if (st.overflow !== 0) throw new Error(`the lobby should fit at ${st.width}px, overflow ${st.overflow}`);
  // Context first (this video is often seen alone), on a slow drift.
  const {width: VW, height: VH} = d.viewport;
  const vo0 = d.say('n0', {wait: false});
  await wcam(d, {x: VW * 0.03, y: VH * 0.05, width: VW * 0.94, height: VH * 0.94}, {ms: Math.round(d.sayDurs.n0 * 1000)});
  await vo0;
  // Name agnt and responsive mode, then the one click.
  const vo1 = sayOver(d, 'n1');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3900, sfx: false});
  await wcam(d, null, {ms: 3000});
  await vo1;
  const vo1b = sayOver(d, 'n1b');
  await vo1b.at('and check all', 900);
  await d.click(await sweepButton(d), {frame: 'chrome', ms: 800});
  let rows = await sweepRows(d);
  const broken = rows.filter((r) => !r.fits).length;
  if (rows.length !== 6 || broken !== 5) throw new Error(`narration says 5 of 6 widths break, the sweep says ${broken} of ${rows.length}`);
  await vo1b;
  await d.hideCursor();
  d.mark('red-sweep');
  d.beat('sweep');
  const vo2 = d.say('n2', {wait: false});
  await wcam(d, await chipsBox(d), {ms: 900});
  await vo2;
  await wcam(d, null, {ms: 500});

  // Open the phone result: the components appear as numbered causes.
  d.beat('phone');
  const vo3 = sayOver(d, 'n3');
  await vo3.at('You open up', 300);
  await d.click(`${R('sweep-row')}:has-text("375px")`, {frame: 'chrome', ms: 700});
  st = await settle(d);
  // Fold the results away so the cause cards get the full stage height.
  await d.click(`${R('sweep-results')} button:has-text("Close")`, {frame: 'chrome', ms: 600});
  await d.sleep(300);
  st = await settle(d);
  if (st.width !== 375 || st.causes.length < 3) throw new Error(`375px should show the component causes: ${st.width} / ${st.causes.length}`);
  await d.hideCursor();
  await vo3;

  // Component by component: frame the card and its outline, stack its preview.
  const lines = ['n4', 'n5', 'n6'];
  const want = ['flex-wrap', 'grid-template-columns', 'min-width'];
  const cue = ['but nobody ever', 'however small', "And your phone's"];
  let prev = st.overflow;
  for (let i = 0; i < 3; i++) {
    const c = st.causes.find((x) => x.n === i + 1);
    if (!c || c.property !== want[i]) throw new Error(`cause ${i + 1} should be ${want[i]}, got ${c && c.property}`);
    const card = await chromeBox(d, `[data-cause-callout="${i + 1}"]`);
    const badge = await chromeBox(d, `[data-cause-badge="${i + 1}"]`, {timeout: 600}).catch(() => card);
    d.beat('cause-' + (i + 1));
    const vo = sayOver(d, lines[i]);
    await wcam(d, union(card, {...badge, width: badge.width + 380, height: badge.height + 160}), {s: 1.5, ms: 750});
    // The workbench lays its cards out again after a toggle, from measured
    // boxes; with the camera shifted down (causes 2 and 3) it would lay them
    // out over the toolbar. So pull back first, and click at camera 1.
    if (i) { await vo.at(cue[i], 900); await wcam(d, null, {ms: 700}); }
    await vo.at(cue[i], 0);
    await zclick(d, `[data-cause-callout="${i + 1}"] ${R('preview-fix')}`, {after: 700});
    const sp = await state(d);
    if (!sp.preview || sp.preview.overflow >= prev) throw new Error(`preview of cause ${i + 1} should shrink the spill below ${prev}: ${JSON.stringify(sp.preview)}`);
    prev = sp.preview.overflow;
    await vo;
  }
  await d.hideCursor();
  if (prev <= 0) throw new Error('narration says the previews do not reach zero; they did');
  d.beat('previews');
  const vo7 = d.say('n7', {wait: false});
  const head = await chromeBox(d, R('headline'));
  // The headline (765 → what is left) with the three switched-on cards under it.
  await wcam(d, {x: head.x, y: 0, width: VW * 0.68, height: VH * 0.68}, {s: 1.4, ms: 900});
  await vo7;
  d.beat('send');
  const vo8 = sayOver(d, 'n8');
  await wcam(d, null, {ms: 700});

  // Diagnosis is not the fix: clear the previews and hand the report over.
  await d.click(`${R('headline')} button:has-text("Reset")`, {frame: 'chrome', ms: 600});
  await d.click(`${R('primary')}[data-mode="send"]`, {frame: 'chrome', ms: 800});
  await d.sleep(500);
  await d.hideCursor();
  await d.lane(620, {ms: 700, reflow: false, side: 'right'});
  await show({t: 'user', s: 'the lobby breaks on phones'}, call('read your request'));
  const [e] = await proxylog(d, {types: ['responsive_request'], limit: 1});
  const rq = e && e.responsive_request;
  if (!rq || rq.width !== 375 || !(rq.causes || []).length) throw new Error('responsive_request missing: ' + JSON.stringify(rq && {w: rq.width}));
  await vo8.at('Claude gets every', 0);
  await show({t: 'warn', s: `${rq.width}px wide · +${rq.overflow}px · ${rq.causes.length} causes`});
  for (const c of rq.causes.slice(0, 3)) {
    await show({t: 'out', s: `${c.n} ${causeName(c)} · ${c.property}`});
    await d.sleep(600);
  }
  await vo8;

  const vo9 = sayOver(d, 'n9');
  await vo9.at('On a narrow', 300);
  applyPhoneFix(stylesPath(demoDir));
  await show({t: 'note', s: ''}, call('Edit app/styles.css'),
    {t: 'ok', s: '.layout   stacks under 900px'});
  await vo9.at('the games wrap');
  await show({t: 'ok', s: '#game-grid  auto-fill 240px'});
  await vo9.at("and the leaderboard's");
  await show({t: 'ok', s: '#board-table  no min-width'},
    {t: 'ok', s: 'under 600px  nav, 2 columns off'});
  await d.cf().waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth + 1, undefined, {timeout: 8000});
  await show({t: 'note', s: 'styles.css hot-reloaded'});
  await vo9;
  await d.unhud();
  await d.lane(0, {ms: 500});

  // Every width again.
  d.beat('resweep');
  const vo10 = sayOver(d, 'n10');
  await vo10.at('And this time', 900);
  await d.click(await sweepButton(d), {frame: 'chrome', ms: 800});
  rows = await sweepRows(d);
  if (rows.length !== 10 || rows.some((r) => !r.fits)) throw new Error('narration says ten widths, all fit: ' + JSON.stringify(rows));
  await d.hideCursor();
  st = await settle(d);
  if (st.width !== 375 || st.overflow !== 0 || !st.lastSent || st.lastSent.outcome !== 'fixed') {
    throw new Error('the sweep should land back on 375 and verify: ' + JSON.stringify({w: st.width, o: st.overflow, sent: st.lastSent}));
  }
  await wcam(d, await chipsBox(d), {ms: 900});
  await vo10.at('And all ten', 0);
  d.sfx('chime');
  await vo10;
  // The tagline starts on the last shot; the cut to the card is the pause
  // before "live."
  const vo11 = d.say('n11a', {wait: false, breathMs: 0});
  await wcam(d, null, {ms: 700});
  await wcam(d, {x: VW * 0.05, y: VH * 0.2, width: VW * 0.9, height: VH * 0.8}, {ms: Math.max(600, Math.round(d.sayDurs.n11a * 1000) - 800)});
  await vo11;
  d.mark('tagline');
  await d.sleep(700);
}
