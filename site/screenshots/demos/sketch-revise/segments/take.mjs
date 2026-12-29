// The round trip when the build is not right. On a greenhouse control screen
// the user draws two labelled boxes side by side, and the scripted AI builds
// them with a real mistake in the stylesheet: the two columns only start at
// 1400px, so in this 1280px window the panels stack. agnt's own compare
// measures the miss on reload. The user reopens the drawing from the compare
// bar (Edit sketch), adds a note and sends it; the AI fixes the breakpoint and
// compare measures both panels in place. Before the first send, the user also
// edits the sketch from its chip in the panel, which replaces the chip. The
// take throws unless the chip is replaced, the first check really fails, and the second check passes within MAX_DELTA.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, execJSON, reload} from './ai.mjs';
import {seed, APP} from '../seed.mjs';
import {sayOver, chromeBox, rectOf, drawBox, write, tool, openSketch, sketching, attach, send, closePanel, chips, laneLog, cut, swap} from './hand.mjs';

const MAX_DELTA = 6;
const NOTE = 'side by side';
const VERDICTS = `JSON.stringify((window.__devtool_sketch.compareInfo()||{boxes:[]}).boxes.map(function(b){
  return {label:b.label, status:b.status, delta:b.delta, text:b.text}; }))`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const sketchOf = (m) => (m.attachments || []).filter((a) => a.type === 'sketch');

const api = async (d, name) => {
  const res = await fetch(new URL('/api/' + name, d.env.PROXY_URL));
  if (!res.ok) throw new Error(`GET /api/${name} → ${res.status}`);
  return res.json();
};
const ghostUp = async (d) => { await d.cf().waitForSelector('#__devtool-sketch-ghost', {timeout: 8000}); await d.sleep(300); };

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
  return {};
}

export default async function run(d) {
  const cf = d.cf();

  // 1. Two labelled boxes in the empty space under the numbers.
  await d.sleep(600);
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3900, sfx: false});
  await vo2;
  const vo2b = sayOver(d, 'n2b');
  await openSketch(d);
  await cf.evaluate(() => { window.__devtool_sketch.state.strokeColor = '#f59e0b'; });   // the dock's Amber swatch
  const m = await rectOf(d, 'main');
  const stats = await rectOf(d, '.stats');
  const W = m.w - 112, gap = 24, top = Math.round(stats.y + stats.h + 28), H = 270;
  const wide = {x: 56, y: top, w: (W - gap) * 2 / 3, h: H};
  const narrow = {x: wide.x + wide.w + gap, y: top, w: (W - gap) / 3, h: H};
  await tool(d, 'rectangle');
  await vo2b;
  // Opening the panel and the sketch takes longer on a busy machine, so the
  // boxes have their own line, spoken as they are drawn.
  const vo2c = sayOver(d, 'n2c');
  await drawBox(d, wide, 1100);
  await tool(d, 'text');
  const low = top + H - 58;                   // labels sit low, clear of the panels' own headings
  await write(d, wide.x + 26, low, 'Watering today');
  await tool(d, 'rectangle');
  await drawBox(d, narrow, 800);
  await vo2c;

  // 2. Attached, with one label missing: Edit on the chip reopens the drawing,
  // and attaching again replaces the chip.
  const vo3 = sayOver(d, 'n3');
  await attach(d);
  const c1 = await chips(d);
  await vo3.at('You just open', 200);
  await d.click(await chromeBox(d.page.locator('.__devtool-chip-edit')), {frame: 'chrome', ms: 420, after: 400});
  await sketching(d);
  await tool(d, 'text');
  await vo3.at('and add the label', 300);
  await write(d, narrow.x + 26, low, 'Alerts');
  await vo3.at('And the new version', 300);
  await attach(d);
  await d.sleep(300);
  const c2 = await chips(d);
  if (c1.length !== 1 || c2.length !== 1 || c2[0] === c1[0] || !/Alerts/.test(c2[0])) throw new Error('the edited sketch did not replace its chip: ' + JSON.stringify([c1, c2]));
  await vo3;

  // 3. Send, and the first build.
  const vo3b = sayOver(d, 'n3b');
  await send(d);
  const first = await panelMessage(d, (x) => sketchOf(x).length === 1);
  const digest = sketchOf(first)[0].summary || '';
  if (!/Watering today/.test(digest) || !/Alerts/.test(digest)) throw new Error('the sketch lost its labels: ' + digest);
  const watering = await api(d, 'watering'), alerts = await api(d, 'alerts');
  const show = laneLog(d);
  await d.lane(700, {ms: 500, fit: 'scale'});
  await show({t: 'call', s: 'read your message'}, {t: 'ok', s: cut(digest, 110)});
  await vo3b.at('and it builds', 0);
  await show({t: 'call', s: 'Edit index.html  styles.css'}, {t: 'ok', s: '+ section.watering  section.alerts'});
  const alertRows = (list) => list.map((a) => `<li><b>${a.at}</b> ${esc(a.text)}</li>`).join('');
  const html = path.join(APP, 'index.html'), css = path.join(APP, 'styles.css');
  const build = `  <div class="work">\n    <section class="watering"><h2>Watering today</h2>` +
    watering.map((w) => `<div class="bed"><span>${w.time}  ${esc(w.bed)}</span><i style="width:${w.share * 3}px"></i><b>${w.litres} L</b></div>`).join('') +
    `</section>\n    <section class="alerts"><h2>Alerts</h2><ul>${alertRows(alerts)}</ul></section>\n  </div>\n`;
  fs.writeFileSync(html, swap(fs.readFileSync(html, 'utf8'), [['</main>', build + '</main>']]));
  fs.appendFileSync(css, `.work { display: grid; grid-template-columns: minmax(0, 1fr); gap: ${gap}px; margin-top: 28px; }
@media (min-width: 1400px) { .work { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); } }
.work section { min-height: ${H}px; padding: 20px 26px; background: var(--panel); border-top: 6px solid var(--lamp); }
.work h2 { margin: 0 0 10px; font-size: 34px; line-height: 1.1; }
.bed { display: flex; align-items: center; gap: 16px; padding: 10px 0; white-space: pre; }
.bed span { width: 170px; }
.bed b { font-size: 26px; line-height: 1; }
.bed i { height: 24px; background: var(--water); }
.alerts ul { margin: 0; padding: 0; list-style: none; }
.alerts li { padding: 10px 0; border-bottom: 2px solid var(--line); }
.alerts li b { color: var(--warn); margin-right: 8px; }
`);
  await vo3b.at('greenhouse', 0);
  await d.unhud();
  await d.lane(0, {ms: 450});
  await vo3b;

  // 3. agnt's own check after the reload: a real miss.
  await reload(d);
  await cf.evaluate(() => scrollTo(0, 0));
  await ghostUp(d);
  const miss = await execJSON(d, VERDICTS);
  const byLabel = (list, l) => list.find((v) => v.label === l) || {};
  console.log('  first check', JSON.stringify(miss));
  if (byLabel(miss, 'Alerts').status !== 'missing' || !(byLabel(miss, 'Watering today').delta > 200)) throw new Error('the first build was not measured as a miss: ' + JSON.stringify(miss));
  await cf.evaluate(() => window.__devtool_sketch.compare(true)); // stays until it is edited: the voice reads it out
  d.mark('missed');
  d.beat('missed');
  d.sfx('thud');
  const vo4 = sayOver(d, 'n4');
  await d.sleep(5000);                        // the cold open plays this stretch
  await vo4.at('And in the space', 200);
  await d.focus({x: (narrow.x - 60) * d.uiZoom, y: (narrow.y - 60) * d.uiZoom, width: (narrow.w + 100) * d.uiZoom, height: (narrow.h + 80) * d.uiZoom}, {scale: 1.7, ms: 1000});
  await vo4;

  // 4. Edit sketch: the same drawing, one note more.
  const vo5 = sayOver(d, 'n5');
  await d.unfocus({ms: 700});
  await vo5.at('You press Edit', 100);
  await d.click('#__devtool-sketch-compare-edit', {ms: 600, after: 450});
  await sketching(d);
  const back = await cf.evaluate(() => window.__devtool_sketch.toJSON().elements.length);
  if (back !== 4) throw new Error('Edit sketch did not bring back the four marks, got ' + back);
  await tool(d, 'text');
  await vo5.at('You write side', 200);
  await write(d, wide.x + wide.w - 60, wide.y + wide.h + 12, NOTE);
  await vo5.at('in case', -600);
  await attach(d);
  if ((await chips(d)).length !== 1) throw new Error('expected one sketch in the panel');
  await vo5.at('and you send it', 300);
  await send(d);
  await vo5;

  // 6. The AI reads the one sketch and fixes the cause.
  const vo7 = sayOver(d, 'n7');
  const second = await panelMessage(d, (x) => sketchOf(x).some((a) => (a.summary || '').includes(NOTE)));
  if (sketchOf(second).length !== 1) throw new Error('Claude got ' + sketchOf(second).length + ' sketches, not one');
  const cols = await execJSON(d, `JSON.stringify({w:innerWidth, cols:getComputedStyle(document.querySelector('.work')).gridTemplateColumns.split(' ').length})`);
  if (cols.w >= 1400 || cols.cols !== 1) throw new Error('the cause is not what the voice says: ' + JSON.stringify(cols));
  const show2 = laneLog(d);
  await d.lane(700, {ms: 500, fit: 'scale'});
  await show2({t: 'call', s: 'read your message'}, {t: 'ok', s: `the same 2 boxes · note "${NOTE}"`});
  await vo7.at('to find out why', 0);
  await show2({t: 'call', s: 'measure the columns'}, {t: 'out', s: `window ${cols.w}px · ${cols.cols} column`});
  await vo7.at("only in a window");
  await show2({t: 'err', s: '2 columns start at 1400px'});
  await vo7.at("So that's one number");
  fs.writeFileSync(css, swap(fs.readFileSync(css, 'utf8'), [['@media (min-width: 1400px)', '@media (min-width: 900px)']]));
  await show2({t: 'call', s: 'Edit styles.css'}, {t: 'err', s: '- min-width: 1400px'}, {t: 'ok', s: '+ min-width: 900px'});
  await vo7;
  await d.unhud();
  await d.lane(0, {ms: 450});

  // 7. The same check, passing.
  await reload(d);
  await ghostUp(d);
  const good = await execJSON(d, VERDICTS);
  console.log('  second check', JSON.stringify(good));
  if (good.length !== 2 || good.some((v) => !['built', 'changed'].includes(v.status) || !(v.delta <= MAX_DELTA))) throw new Error('the fixed build is not where it was drawn: ' + JSON.stringify(good));
  await cf.evaluate(() => window.__devtool_sketch.compare(true));
  d.mark('landed');
  d.beat('landed');
  d.sfx('chime');
  const vo8 = sayOver(d, 'n8');
  await d.hideCursor();
  await vo8;
  const vo8b = sayOver(d, 'n8b');
  await vo8b.at('But now', 0);
  await cf.evaluate(() => window.__devtool_sketch.hideCompare());
  await vo8b;
  const vo9 = sayOver(d, 'n9a', {breathMs: 0});
  await d.push('.work', {scale: 1.06, ms: 2400, pad: 40});
  await vo9;
  d.mark('tagline');
  await d.sleep(600);
}
