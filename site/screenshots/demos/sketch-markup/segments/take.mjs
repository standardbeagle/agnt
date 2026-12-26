// Marking up a finished page. A small theatre's season page has four mistakes:
// a typo, a wrong price, a button nobody notices and a notice at the bottom.
// Through the real sketch dock the user drops two numbered pins with notes
// (red), circles the button (green) and draws an arrow from the notice to the
// title (blue). A slip is undone and a stray line is erased. The scripted AI
// reads agnt's description of the marks from the proxy log, edits the page
// source and reloads. The take throws unless each mark names the element it was
// put on, the two slips are really gone from what is sent, and each of the four
// corrections is measured on the reloaded page.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, execJSON, reload} from './ai.mjs';
import {seed, APP} from '../seed.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';
import {sayOver, inChrome, rectOf, stroke, line, write, tool, moreTool, openSketch, attach, send, closePanel, laneLog, cut, swap, at} from './hand.mjs';

const RED = '#f43f5e', GREEN = '#10b981', BLUE = '#3b82f6';
const N_TYPO = 'should be: season', N_PRICE = '$24, not $18', N_BOOK = 'bigger, in our green', N_MOVE = 'move this up here';

// Ink: the Style button's popover, then the swatch.
const ink = async (d, name) => {
  await d.click('#__devtool-sketch button[aria-label="Ink, stroke and text size"]', {ms: 320, after: 220});
  await d.click(`#__devtool-sketch button[aria-label^="${name} ink"]`, {ms: 280, after: 160});
};
const marks = (d) => d.cf().evaluate(() => window.__devtool_sketch.toJSON().elements.map((e) => ({type: e.type, text: e.text || '', color: e.strokeColor})));
const count = async (d, type) => (await marks(d)).filter((m) => m.type === type).length;

// What the page shows now, for each of the four corrections.
const PAGE = `(function(){
  var q=function(s){return document.querySelector(s)}, r=function(s){return q(s).getBoundingClientRect()};
  var b=getComputedStyle(q('.book'));
  return JSON.stringify({title:q('h1').textContent, price:q('.play.p1 .price').textContent,
    book:{h:Math.round(r('.book').height), w:Math.round(r('.book').width), bg:b.backgroundColor},
    notice:{top:Math.round(r('.notice').top), ledeBottom:Math.round(r('.lede').bottom), playsTop:Math.round(r('.plays').top)}});
})()`;

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
  return {before: await execJSON(d, PAGE)};
}

export default async function run(d) {
  const cf = d.cf();
  const {before} = d.prep;
  if (before.title !== 'Autumn seasn opens Friday' || before.price !== '$18' || before.notice.top < before.notice.playsTop) throw new Error('the page does not start with its mistakes: ' + JSON.stringify(before));

  // 1. The clean page, once the hook's line has finished; then agnt's panel → Sketch.
  const HOOK = JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).segments[0].dur;
  const drift = d.push('.intro', {scale: 1.07, ms: 10000, pad: 60});
  await d.sleep(Math.max(300, (0.4 + d.sayDurs.n1 - HOOK) * 1000 + 350));
  const vo1b = sayOver(d, 'n1b');
  await vo1b;
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3900, sfx: false});
  await drift;
  await d.unfocus({ms: 900});
  await vo2;
  const vo2b = sayOver(d, 'n2b');
  await openSketch(d);
  await ink(d, 'Red');
  await moreTool(d, 'Pin');
  await vo2b;

  // 2. Two numbered pins, a note beside each.
  const vo3 = sayOver(d, 'n3');
  const h1 = await rectOf(d, 'h1');
  const price = await rectOf(d, '.play.p1 .price');
  const pin1 = {x: h1.x + 366, y: h1.y + 12}, pin2 = {x: price.x + price.w - 3, y: price.y + 8};
  await d.click(at(d, pin1.x, pin1.y), {ms: 700, after: 200});
  await vo3.at('the price of', 200);
  await d.click(at(d, pin2.x, pin2.y), {ms: 700, after: 200});
  if (await count(d, 'marker') !== 2) throw new Error('expected two pins: ' + JSON.stringify(await marks(d)));
  await vo3.at('and then you write', 0);
  await tool(d, 'text');
  await vo3.at("It's season", 500);
  await write(d, pin1.x + 34, h1.y + h1.h + 20, N_TYPO); // under the title: the dock covers the space above it
  await vo3.at("And it's twenty-four", 200);
  await write(d, pin2.x + 44, pin2.y - 2, N_PRICE);
  await vo3;

  // 3. Green: circle the button (the Ellipse tool, double-click on it).
  const vo4 = sayOver(d, 'n4');
  await ink(d, 'Green');
  await tool(d, 'ellipse');
  const book = await rectOf(d, '.book');
  const c = at(d, book.x + book.w / 2, book.y + book.h / 2);
  await d.moveTo(c.x, c.y, {ms: 500});
  await vo4.at('circle the button', 0);
  await d.page.mouse.dblclick(c.x, c.y);
  d.sfx('tick');
  await d.sleep(250);
  if (await count(d, 'ellipse') !== 1) throw new Error('the button was not circled');
  await tool(d, 'text');
  await vo4.at("That's the one thing", 0);
  await write(d, book.x - 96, book.y + book.h + 22, N_BOOK);
  await vo4;

  // 4. Blue: an arrow from the notice to the space under the title.
  const vo5 = sayOver(d, 'n5');
  await ink(d, 'Blue');
  await d.click('#__devtool-sketch button[aria-label="Ink, stroke and text size"]', {ms: 200, after: 120}); // close it: the notice is next
  await tool(d, 'arrow');
  const notice = await rectOf(d, '.notice');
  const lede = await rectOf(d, '.lede');
  await vo5.at('It ought to be', 100);
  await stroke(d, line({x: notice.x + notice.w - 24, y: notice.y + 10}, {x: lede.x + lede.w - 40, y: lede.y + lede.h - 6}, 30), 1500);
  d.sfx('tick');
  await tool(d, 'text');
  await write(d, notice.x + notice.w + 26, notice.y + 10, N_MOVE);
  await vo5;
  d.mark('marked');
  await d.sleep(250);

  // 5. Two slips: a stray line erased, a stray box undone.
  const keep = (await marks(d)).length;
  const vo6 = sayOver(d, 'n6');
  const p3 = await rectOf(d, '.play.p3');
  await vo6.at("and you don't have", 0); // the hook's footage ends before the first slip
  await tool(d, 'rectangle');
  await stroke(d, line({x: p3.x + 190, y: p3.y + 60}, {x: p3.x + 310, y: p3.y + 120}), 420);
  await tool(d, 'arrow');
  await stroke(d, line({x: p3.x + 60, y: p3.y + 108}, {x: p3.x + 160, y: p3.y + 84}), 380);
  if ((await marks(d)).length !== keep + 2) throw new Error('the two slips were not drawn');
  await vo6.at('for the last thing', 400);
  await d.click('#__devtool-sketch button[aria-label^="Undo"]', {ms: 360, after: 260});
  if ((await marks(d)).length !== keep + 1) throw new Error('undo did not take back the last mark');
  await vo6.at("And there's an eraser", 0);
  await moreTool(d, 'Eraser');
  await d.click(at(d, p3.x + 250, p3.y + 90), {ms: 360, after: 260});
  const left = await marks(d);
  if (left.length !== keep || left.some((m) => m.type === 'rectangle')) throw new Error('the eraser did not take off the stray box: ' + JSON.stringify(left));
  await vo6;
  const colours = new Set(left.map((m) => m.color));
  for (const want of [RED, GREEN, BLUE]) if (!colours.has(want)) throw new Error('no mark in ' + want + ': ' + JSON.stringify(left));

  // 6. Attach, send.
  const vo7 = sayOver(d, 'n7');
  await attach(d);
  await vo7.at("because you've", 0);
  await send(d);
  await vo7;

  // 7. The AI's side: agnt's description of every mark.
  const vo8 = sayOver(d, 'n8');
  const pm = await panelMessage(d, (m) => (m.attachments || []).some((a) => a.type === 'sketch'));
  const sum = pm.attachments.find((a) => a.type === 'sketch').summary || '';
  const items = sum.replace(/^\d+ shapes?: /, '').split(/;\s*(?=\d+\)\s)/).map((s) => s.replace(/^\d+\)\s*/, ''));
  const need = [[/^pin 1 on h1 .*note: "should be: season"/, 'the typo pin'], [/^pin 2 on span\.price .*note: "\$24, not \$18"/, 'the price pin'],
    [/^ellipse .*a\.book .*note: "bigger, in our green"/, 'the circled button'], [/^arrow from p\.notice .* to p\.lede .*note: "move this up here"/, 'the arrow']];
  for (const [re, what] of need) if (!items.some((s) => re.test(s))) throw new Error('agnt did not describe ' + what + ': ' + sum);
  if (items.length !== 4) throw new Error('expected exactly four marks: ' + sum);
  const show = laneLog(d);
  await d.lane(760, {ms: 500, fit: 'scale'});
  await show({t: 'call', s: 'read your message'});
  const cues = ['For each one', 'what you drew', 'and what you wrote', 'and exactly which'];
  for (const [i, [re]] of need.entries()) { await vo8.at(cues[i]); await show({t: 'ok', s: cut(items.find((s) => re.test(s)), 150)}); }
  await vo8;

  // 8. The edits, in the page source.
  const vo9 = sayOver(d, 'n9');
  const html = path.join(APP, 'index.html'), css = path.join(APP, 'styles.css');
  const noticeHTML = '<p class="notice">Winter Light is nearly full: 12 seats left.</p>';
  fs.writeFileSync(html, swap(fs.readFileSync(html, 'utf8'), [
    ['Autumn seasn opens', 'Autumn season opens'],
    ['<p>Fri 18 Sep, 7:30 pm</p><span class="price">$18</span>', '<p>Fri 18 Sep, 7:30 pm</p><span class="price">$24</span>'],
    ['  ' + noticeHTML + '\n', ''],
    ['<p class="lede">Three plays on one small stage.</p></div>', '<p class="lede">Three plays on one small stage.</p>\n      ' + noticeHTML + '</div>']]));
  fs.writeFileSync(css, swap(fs.readFileSync(css, 'utf8'), [
    ['.book { color: #5d716e; font-size: 16px; text-decoration: none; padding: 12px 22px; border: 1px solid var(--line); border-radius: 4px; }',
      '.book { color: #fff; background: var(--green); font-size: 22px; font-weight: 700; text-decoration: none; padding: 18px 34px; border-radius: 6px; }'],
    ['margin: 32px 0 0; padding: 12px 18px;', 'margin: 14px 0 0; padding: 8px 16px;']]));
  await show({t: 'call', s: 'Edit index.html'}, {t: 'ok', s: '+ Autumn season opens Friday'});
  await d.sleep(600);
  await show({t: 'ok', s: '+ Winter Light  $24'});
  await d.sleep(600);
  await show({t: 'ok', s: '+ p.notice, now under p.lede'});
  await d.sleep(900);
  await show({t: 'call', s: 'Edit styles.css'}, {t: 'ok', s: '+ .book  green, larger'});
  await vo9.at('so there', 0);
  await d.unhud();
  await d.lane(0, {ms: 450});
  await vo9;
  await reload(d);
  await hideButton(d); // it would cover the new price

  // 9. Each correction, measured on the live page.
  const now = await execJSON(d, PAGE);
  const bad = [];
  if (now.title !== 'Autumn season opens Friday') bad.push('title');
  if (now.price !== '$24') bad.push('price');
  if (now.book.bg !== 'rgb(15, 122, 95)' || now.book.h * now.book.w < 1.8 * before.book.h * before.book.w) bad.push('button');
  if (now.notice.top < now.notice.ledeBottom || now.notice.top > now.notice.playsTop) bad.push('notice');
  if (bad.length) throw new Error('not corrected: ' + bad.join(', ') + ' ' + JSON.stringify(now));
  console.log('  measured', JSON.stringify({before, now}));
  // agnt lays the marks back over the page for a moment; put them away so the
  // result reads on its own.
  await cf.waitForSelector('#__devtool-sketch-ghost', {timeout: 8000});
  await cf.evaluate(() => window.__devtool_sketch.hideCompare());
  d.mark('fixed');
  d.beat('fixed');
  d.sfx('chime');
  const vo10 = sayOver(d, 'n10');
  await vo10.at("It's a season");
  await d.label('h1', 'spelled right', {tone: 'good'});
  await vo10.at("The first play's");
  await d.label('.play.p1 .price', '$18 → $24', {tone: 'good'});
  await vo10.at("You really can't");
  await d.label('.book', `${before.book.w} × ${before.book.h} → ${now.book.w} × ${now.book.h}`, {tone: 'good'});
  await vo10.at('And the notice');
  await d.label('.notice', 'moved up', {tone: 'good', side: 'right'});
  await vo10;
  await d.sleep(300);
  await d.clearLabels();
  const vo11 = sayOver(d, 'n11a', {breathMs: 0});
  await d.push('.intro', {scale: 1.08, ms: 2600, pad: 60});
  await vo11;
  d.mark('tagline');
  await inChrome(d, () => 0);
  await d.sleep(600);
}
